import assert from 'node:assert/strict'
import test from 'node:test'

// The tests exercise the compiled module produced by yarn build.
/* eslint-disable n/no-unpublished-import */
import { UpdateActions } from '../dist/actions.js'
import { getDeviceSchema } from '../dist/config.js'
import { UpdateFeedbacks } from '../dist/feedbacks.js'
import { parseSettingsResponse } from '../dist/settingsParser.js'
import { StController } from '../dist/stcontroller.js'
/* eslint-enable n/no-unpublished-import */

const host = '192.0.2.36'

function studioPacket(inner) {
	const header = Buffer.alloc(24)
	header.fill(0xff, 0, 2)
	header.write('Studio-T', 16)
	return Buffer.concat([header, Buffer.from(inner, 'hex')])
}

function harness(model, ack) {
	const packets = []
	const controller = Object.assign(Object.create(StController.prototype), {
		model,
		actions: getDeviceSchema(model).cmdSchema,
		authorizedIps: new Set([host]),
		sessionEstablished: new Set([host]),
		pendingAcks: new Map(),
		mcastDeliveries: new Set(),
		deviceState: new Map(),
		sendQueue: Promise.resolve(),
		pendingCommandCount: 0,
		ensureMembershipFor: async () => {},
		buildHeader: async () => studioPacket(''),
		requestAllSettings: async () => {},
		txSocket: {
			send(packet, _port, destination, callback) {
				assert.equal(destination, host)
				packets.push(packet.subarray(24).toString('hex'))
				callback()
				controller.handleIncoming(studioPacket(ack), host)
			},
		},
	})
	const instance = {
		activeModel: model,
		host,
		config: {},
		stController: controller,
		setActionDefinitions(definitions) {
			this.actions = definitions
		},
		setFeedbackDefinitions(definitions) {
			this.feedbacks = definitions
		},
	}
	UpdateActions(instance)
	UpdateFeedbacks(instance)
	return { instance, controller, packets }
}

// Commands and aggregate replies from Model 5365 MCU 1.12.
const cases = [
	{
		id: '5365_14_11',
		savedChannel: 0,
		request: '5a1402021106a5',
		status:
			'5a8a00071200040d120e05060504150320100b14000801011401131716170b140108010214021317161709140206010111061317091403060102110013170c0d0a0001010102030317041704',
	},
	{
		id: '5365_14_11',
		savedChannel: 1,
		request: '5a1403021106e0',
		status:
			'5a8a00071200040d120e05060504150320100b14000801011401131716170b140108010214021317161709140206010111001317091403060102110613170c0d0a000101010203031704170b',
	},
	{
		id: '5365_14_14',
		savedChannel: 2,
		request: '5a140002140323',
		status:
			'5a8a00071200040d120e05060504150320100b14000801011403131716170b140108010214021317161709140206010111001317091403060102110013170c0d0a000101010203031704171e',
	},
	{
		id: '5365_14_14',
		savedChannel: 3,
		request: '5a140102140366',
		status:
			'5a8a00071200040d120e05060504150320100b14000801011401131716170b140108010214031317161709140206010111001317091403060102110013170c0d0a00010101020303170417ff',
	},
	{
		id: '5365_14_16',
		savedChannel: 2,
		request: '5a140002161fb0',
		status:
			'5a8a00071200040d120e05060504150320100b140008010114011317161f0b140108010214021317161709140206010111001317091403060102110013170c0d0a0001010102030317041fef',
	},
	{
		id: '5365_14_16',
		savedChannel: 3,
		request: '5a140102161ff5',
		status:
			'5a8a00071200040d120e05060504150320100b14000801011401131716170b140108010214021317161f09140206010111001317091403060102110013170c0d0a0001010102030317041744',
	},
]

test('5365 saved dropdown IDs resolve to the firmware channel for send, feedback and Learn', async () => {
	const { instance, controller, packets } = harness('5365', '5a94007f')
	for (const { id, savedChannel, request, status } of cases) {
		const value = Buffer.from(request, 'hex')[5]
		const action = instance.actions[id]
		const busOption = action.options.find(({ id: option }) => option === 'busCh')
		assert.ok(busOption.choices.some(({ id: choice }) => choice === savedChannel))

		await action.callback({ options: { busCh: savedChannel, value } })
		assert.equal(packets.at(-1), request)
		controller.applyParsedSettings(host, parseSettingsResponse('5365', studioPacket(status)))
		assert.equal(instance.feedbacks[id].callback({ options: { busCh: savedChannel } }), value)
		assert.deepEqual(action.learn({ options: { busCh: savedChannel } }), { busCh: savedChannel, value })
		assert.equal(instance.feedbacks[id].callback({ options: { busCh: String(savedChannel) } }), value)
	}
	assert.equal(packets.length, cases.length)
})

const outputSnapshots = {
	354: '5a8a000512000213180c090a040121002001220023000d1c020a000003020200050006001114000e000203000c00040f0a010b0005001114010e000203000c00040f0a010b0005001114020e000203000c00040f0a010b0005001114030e000203000c00040f0a010b0005000b',
	'354A':
		'5a8a000512000213180c090a040121002001220023000d1c020a000903020200050006001114000e000203000c00040f0a010b0005001114010e000203000c00040f0a010b0005001114020e000203000c00040f0a010b0005001114030e000203000c00040f0a010b000500da',
	394: '5a8a0006090419001a00051c18020000051c1902000006070400010101061e041a001b00ac',
	395: '5a8a000c090a3e013f011f0044004800051c18020000051c1902000006070400010101061e041e001f0032',
}

test('each added model reads its scoped output settings from an original MCU reply', () => {
	for (const [model, snapshot] of Object.entries(outputSnapshots)) {
		const outputSettings = parseSettingsResponse(model, studioPacket(snapshot)).filter(({ cmd_id }) => cmd_id === 0x1c)
		const expectedBuses = model.startsWith('354') ? [2] : [24, 25]
		assert.deepEqual([...new Set(outputSettings.map(({ busCh }) => busCh))], expectedBuses, model)
		assert.ok(
			outputSettings.every(({ valueBytes }) => valueBytes.length === 1),
			model,
		)
	}
})
