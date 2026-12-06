import {
	InstanceTypes,
	InstanceBase,
	InstanceStatus,
	SomeCompanionConfigField,
	createModuleLogger,
} from '@companion-module/base'
import { GetConfigFields, resolveHost, resolveModel, getDeviceSchema, type ModuleConfig } from './config.js'
import { UpdateVariableDefinitions, UpdateVariableValues } from './variables.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateActions } from './actions.js'
import { UpdateFeedbacks } from './feedbacks.js'
import { StController } from './stcontroller.js'
import type { DeviceInfo } from './types.js'

const logger = createModuleLogger('ModuleInstance')
const DISCOVERY_WINDOW_MS = 30_000
const DISCOVERY_MAX_MS = 60_000

export type ModuleTypes = InstanceTypes & {
	config: ModuleConfig
}

export default class ModuleInstance extends InstanceBase<ModuleTypes> {
	config!: ModuleConfig
	stController!: StController
	private discoveredDevices: DeviceInfo[] = []
	private discovery?: { abort: AbortController; timer: NodeJS.Timeout; deadline: number }
	private dropdownRefreshUntil = 0
	private destroyed = false
	private controlledHost = ''
	private targetSetup: Promise<void> = Promise.resolve()
	activeModel: string = ''

	constructor(internal: unknown) {
		super(internal)
	}

	async init(config: ModuleConfig): Promise<void> {
		this.config = config
		if (!this.stController) {
			this.stController = new StController()
		}
		this.stController.setFeedbackCallback((feedbackId: string) => {
			this.checkFeedbacks(feedbackId)
		})
		if (config.deviceMac) this.startDiscovery()
		void this.queueTargetSetup()
	}

	private startDiscovery(): void {
		if (!this.stController || this.destroyed || this.discovery) return

		const abort = new AbortController()
		const discovery = {
			abort,
			timer: setTimeout(() => abort.abort(), DISCOVERY_MAX_MS),
			deadline: Date.now() + DISCOVERY_MAX_MS,
		}
		this.discovery = discovery
		if (this.controlledHost && this.controlledHost === this.host) this.limitDiscoveryWindow()
		logger.info('Starting device discovery...')

		void this.stController
			.discoverDevices((device) => this.onDiscovered(device), abort.signal)
			.catch((err) => logger.error(`Discovery failed: ${err}`))
			.finally(() => {
				clearTimeout(discovery.timer)
				abort.abort()
				this.discovery = undefined
				if (!this.destroyed && this.config.deviceMac && !this.host) {
					this.updateStatus(InstanceStatus.ConnectionFailure, `[${this.config.deviceMac}] not found`)
				}
			})
	}

	private limitDiscoveryWindow(): void {
		const discovery = this.discovery
		if (!discovery) return
		const deadline = Date.now() + DISCOVERY_WINDOW_MS
		if (deadline >= discovery.deadline) return
		discovery.deadline = deadline
		clearTimeout(discovery.timer)
		discovery.timer = setTimeout(() => discovery.abort.abort(), DISCOVERY_WINDOW_MS)
	}

	private onDiscovered(device: DeviceInfo): void {
		if (this.discovery?.abort.signal.aborted) return
		const index = this.discoveredDevices.findIndex((entry) => entry.mac === device.mac)
		const previous = this.discoveredDevices[index]
		if (previous?.ip === device.ip && previous.model === device.model) return

		if (previous) this.discoveredDevices[index] = device
		else this.discoveredDevices.push(device)

		// Companion can request the fields again after this save, even if the scan just ended.
		this.dropdownRefreshUntil = Date.now() + 1000
		this.saveConfig(this.config)

		const isSelected = this.config.deviceMac ? device.mac === this.config.deviceMac : device.ip === this.config.host
		if (isSelected) void this.queueTargetSetup()
	}

	async destroy(): Promise<void> {
		this.destroyed = true
		this.discovery?.abort.abort()
		this.stController?.close()
		logger.debug('destroy')
	}

	async configUpdated(config: ModuleConfig): Promise<void> {
		this.config = config
		if (config.deviceMac && !this.host) this.startDiscovery()
		this.limitDiscoveryWindow()
		await this.queueTargetSetup()
	}

	private async queueTargetSetup(): Promise<void> {
		const config = this.config
		this.targetSetup = this.targetSetup
			.then(async () => {
				if (this.destroyed || this.config !== config) return
				const model = resolveModel(config, this.discoveredDevices)
				const host = this.host
				this.syncModel(model)
				const ready = await this.verifyAuthorization(this.controlledHost, host)
				this.controlledHost = ready ? host : ''
				if (this.destroyed || this.config !== config || this.host !== host) return

				if (ready) {
					this.limitDiscoveryWindow()
					const device = this.discoveredDevices.find((entry) => entry.ip === host)
					if (device && device.firmwareMain === undefined) {
						device.firmwareMain = await this.stController.requestFirmwareVersion(host).catch((err) => {
							logger.warn(`Failed to get firmware from ${host}: ${err}`)
							return 'Unknown'
						})
					}
				} else if (!host) {
					if (config.deviceMac) {
						this.updateStatus(InstanceStatus.Connecting, `Waiting for [${config.deviceMac}]`)
					} else {
						this.updateStatus(InstanceStatus.BadConfig, 'Select a device or enter a target IP')
					}
				}

				if (this.destroyed || this.config !== config || this.host !== host) return
				this.updateActions()
				this.updateFeedbacks()
				this.updateVariableDefinitions()
				this.updateVariableValues()
			})
			.catch((err) => logger.error(`Device setup failed: ${err}`))
		return this.targetSetup
	}

	private async verifyAuthorization(previousHost: string, newHost: string): Promise<boolean> {
		if (!newHost) {
			if (previousHost) this.stController.revokeDevice(previousHost)
			return false
		}

		if (this.config.deviceMac) {
			// Auto mode — match by MAC, use whatever IP discovery found it at
			const device = this.discoveredDevices.find((d) => d.mac === this.config.deviceMac)
			if (!device) {
				logger.warn(`Device MAC "${this.config.deviceMac}" not found in current discovery — not authorizing`)
				if (previousHost) this.stController.revokeDevice(previousHost)
				return false
			}

			if (previousHost && previousHost !== newHost) {
				this.stController.revokeDevice(previousHost)
			}
			const wasAuthorized = this.stController.isDeviceAuthorized(newHost)
			if (!wasAuthorized) {
				this.stController.authorizeDevice(newHost)
			}
			if (newHost !== previousHost || !wasAuthorized) {
				await this.fetchSettingsAndEnsureSchema(device.model, newHost)
			}
			this.updateStatus(InstanceStatus.Ok, `Model ${device.model} @ ${newHost}`)
			return true
		}

		// Manual mode — config.host + config.activeModel must match
		const manualModel = String(this.config.activeModel ?? '')
		const discoveredAtIp = this.discoveredDevices.find((d) => d.ip === newHost)

		if (discoveredAtIp) {
			if (discoveredAtIp.model === manualModel) {
				if (previousHost && previousHost !== newHost) this.stController.revokeDevice(previousHost)
				const wasAuthorized = this.stController.isDeviceAuthorized(newHost)
				if (!wasAuthorized) {
					this.stController.authorizeDevice(newHost)
				}
				if (newHost !== previousHost || !wasAuthorized) {
					await this.fetchSettingsAndEnsureSchema(manualModel, newHost)
				}
				this.updateStatus(InstanceStatus.Ok, `Model ${manualModel} @ ${newHost}`)
				return true
			} else {
				logger.error(
					`Device selected (Model ${manualModel}) does not match detected device (Model ${discoveredAtIp.model}) at ${newHost} — commands blocked`,
				)
				this.stController.revokeDevice(newHost)
				this.updateStatus(
					InstanceStatus.ConnectionFailure,
					`Model mismatch: expected ${manualModel}, got ${discoveredAtIp.model}`,
				)
			}
			return false
		}

		logger.info(`${newHost} not in discovered list — probing`)
		if (previousHost && previousHost !== newHost) this.stController.revokeDevice(previousHost)
		this.stController.revokeDevice(newHost)

		const probed = await this.stController.probeDevice(newHost)
		if (!probed) {
			logger.error(`No device responded at ${newHost} — commands blocked`)
			this.updateStatus(InstanceStatus.UnknownWarning, `Device offline: ${newHost}`)
		} else if (probed.model !== manualModel) {
			logger.error(
				`Device selected (Model ${manualModel}) does not match detected device (Model ${probed.model}) at ${newHost} — commands blocked`,
			)
			this.updateStatus(
				InstanceStatus.ConnectionFailure,
				`Model mismatch: expected ${manualModel}, got ${probed.model}`,
			)
		} else {
			logger.info(`Verified Model ${probed.model} at ${newHost}`)
			this.stController.authorizeDevice(newHost)
			await this.fetchSettingsAndEnsureSchema(manualModel, newHost)
			this.updateStatus(InstanceStatus.Ok, `Model ${probed.model} @ ${newHost}`)
			return true
		}
		return false
	}

	private async fetchSettingsAndEnsureSchema(model: string, ip: string): Promise<void> {
		try {
			await this.stController.requestAllSettings(ip)
			if (!getDeviceSchema(model)) {
				logger.warn(`No schema found for Model ${model} — run "GLOBAL: Get All Settings" to create one`)
				return
			}
		} catch (e) {
			logger.warn(`Failed to fetch settings from ${ip}: ${e}`)
		}
	}

	private syncModel(model: string): void {
		this.activeModel = model
		const schema = getDeviceSchema(model)
		if (!schema) {
			logger.warn(`Model "${model}" not found in device schemas`)
			this.stController.setModel(model, [])
			return
		}

		const actions = Array.isArray(schema.cmdSchema) ? schema.cmdSchema : []

		this.stController.setModel(model, actions)
		if (actions.length === 0) {
			logger.warn(`No actions found for model "${model}" — settings decoding will use raw IDs`)
		} else {
			logger.debug(`Loaded ${actions.length} actions for model "${model}"`)
		}
	}

	getConfigFields(): SomeCompanionConfigField[] {
		if (Date.now() >= this.dropdownRefreshUntil) this.startDiscovery()
		return GetConfigFields(this.discoveredDevices, this.config?.deviceMac)
	}

	get host(): string {
		return resolveHost(this.config, this.discoveredDevices)
	}

	get devices(): DeviceInfo[] {
		return this.discoveredDevices
	}

	updateActions(): void {
		UpdateActions(this)
	}

	updateFeedbacks(): void {
		UpdateFeedbacks(this)
	}

	updateVariableDefinitions(): void {
		UpdateVariableDefinitions(this)
	}

	updateVariableValues(): void {
		UpdateVariableValues(this)
	}
}

export { UpgradeScripts }
