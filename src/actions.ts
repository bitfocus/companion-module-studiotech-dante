import ModuleInstance from './main.js'
import { buildActions } from './build-commands.js'
import { getDevicesFolder, getDeviceSchema, getDeviceSchemas, reloadDeviceSchemas } from './config.js'
import { parseSettingId, getNormalizedSchemas, resolveWireChannel } from './types.js'
import { createModuleLogger } from '@companion-module/base'
import path from 'path'

import { parseGetAllSettingsWithDetection, saveModelJsonPretty, updateModelJsonFromSettings } from './settingsParser.js'

const logger = createModuleLogger('Actions')

export function UpdateActions(self: ModuleInstance): void {
	const schemasRaw = getDeviceSchemas()
	const rawActions = buildActions()
	const schemas = getNormalizedSchemas(schemasRaw)
	const wiredActions: any = {}

	const activeModel = self.activeModel

	if (self.config.devMode) {
		wiredActions['global_getAllSettings'] = {
			name: 'GLOBAL: Get All Settings',
			description: 'Use this to create a schema for a new device',
			options: [],
			callback: async () => {
				const model = activeModel
				const ip = self.host

				const buf = await self.stController.requestAllSettings(ip)

				let modelJson = getDeviceSchema(model)

				const { settings: parsed } = parseGetAllSettingsWithDetection(model, buf)
				logger.debug(`parsed reply: ${JSON.stringify(parsed)}`)

				if (!modelJson) {
					logger.info(`Model ${model} has no schema — creating new JSON from settings`)
					modelJson = {
						model,
						cmdSchema: [],
					}
				}

				const updated = updateModelJsonFromSettings(modelJson, parsed, schemas)
				logger.debug(`new Actions json: ${JSON.stringify(updated, null, 2)}`)

				const devicesFolder = getDevicesFolder()
				const schemaPath = path.join(devicesFolder, `Model${model}.json`)
				saveModelJsonPretty(schemaPath, updated)

				reloadDeviceSchemas()

				logger.info(`Model ${model} JSON auto-updated from getAllSettings`)
			},
		}
	}

	for (const [actionId, action] of Object.entries(rawActions)) {
		const { model, cmdId, baseId } = parseSettingId(actionId)

		if (model !== activeModel) continue

		const rawSchema = schemasRaw[model]
		const rawAction = rawSchema?.cmdSchema?.find((a: any) => a.cmd_id === cmdId && a.id === baseId)

		wiredActions[actionId] = {
			...action,
			callback: async (event: any) => {
				const ip = self.host
				const busCh = resolveWireChannel(rawAction, event.options['busCh'])
				const value = rawAction?.value !== undefined ? rawAction.value : event.options['value']
				const idAdd = event.options['idAdd'] ?? 0
				const settingId = baseId + idAdd

				if (rawAction?.wireChannels && busCh === undefined) throw new Error('Select a valid input channel')
				await self.stController.sendAwaitAck(cmdId, busCh, settingId, value, ip)
			},
			...(rawAction?.value === undefined && {
				learn: (event: any) => {
					const ip = self.host
					const idAdd = event.options['idAdd'] ?? 0
					const settingId = baseId + idAdd
					const busCh = resolveWireChannel(rawAction, event.options['busCh'])

					if (rawAction?.wireChannels && busCh === undefined) return undefined
					const current = self.stController.getSettingValue(ip, cmdId, settingId, busCh)
					const valueChoices = rawAction?.options?.find(
						(option: any) => option.id === 'value' && option.type === 'dropdown',
					)?.choices
					if (current === undefined || (valueChoices && !valueChoices.some((choice: any) => choice.id === current))) {
						return undefined
					}

					return { ...event.options, value: current }
				},
			}),
		}
	}

	const activeSchema = schemas[activeModel]
	if (activeSchema) {
		const supportsMicKill = (activeSchema.cmdSchema ?? []).some((a: any) => a.name.includes('Kill'))

		if (supportsMicKill) {
			const actionId = `${activeModel}_micKill`

			wiredActions[actionId] = {
				name: `[Model${activeModel}] Mic Kill`,
				options: [],
				callback: async () => {
					const ip = self.host
					logger.info(`Mic Kill → Model ${activeModel} @ ${ip}`)
					await self.stController.globalMicKill(ip)
					await self.stController.requestAllSettings(ip).catch((err) => {
						logger.warn(`Failed to refresh settings after command: ${err}`)
					})
				},
			}
		}
	}

	self.setActionDefinitions(wiredActions)
}
