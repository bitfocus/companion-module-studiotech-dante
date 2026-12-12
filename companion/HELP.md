## Companion Module for Studio Technologies Dante Devices

### v0.7.10

Controls Studio Technologies Dante intercom and audio devices over your Dante network.

---

#### Supported Devices

| Model              | Description                   |
| ------------------ | ----------------------------- |
| 207 / 207A         | eSports Console               |
| 209                | Talent Console                |
| 214 / 214A / 216A  | Announcer Console             |
| 232 / 234 / 236    | Announcer Console             |
| 348                | Broadcast Console (8-channel) |
| 354 / 354A         | Talk Station                  |
| 370A / 373A / 374A | Desktop Intercom Station      |
| 381                | On-Air Beltpack               |
| 391                | Alerting Unit                 |
| 392                | Visual Indicator Unit         |
| 394 / 395          | GPI/GPO Interface             |
| 545DC              | Party-Line Interface          |
| 5205               | Mic/Line to Dante             |
| 5304               | Dante Intercom Station        |
| 5364               | Headset Interface             |
| 5365               | Headset Interface             |
| 5401A              | Dante Leader Clock            |
| 5414               | Mic Preamp                    |

---

#### Configuration

Opening the connection's configuration panel starts a discovery scan. Devices appear in the **Device** dropdown as they respond. The scan ends 30 seconds after you save the configuration or the selected device is ready, whichever happens first, and lasts at most 60 seconds. If the selected device is already online, the scan starts with a 30-second window.

**Auto Mode (Recommended)**

1. Open the connection's configuration panel and select your device from the **Device** dropdown.
2. Save the configuration. Companion remembers the device by MAC address and looks for it again at startup.

**Manual Mode**

1. Enter the device's **Host IP** address directly.
2. Select the **Model** from the dropdown.
3. The module will verify the device at that IP matches the selected model before sending any commands.

> If a model mismatch is detected, all commands are blocked and the connection status shows the mismatch. Correct the IP or model selection to restore control.

---

#### Actions

Actions are generated automatically from the device's schema. Each setting on the device has a corresponding action. Examples:

- **Mic Gain** — set the microphone preamplifier gain
- **Button Mode** — set the operation mode of a channel button
- **Headset Routing** — route a channel to the headset output
- **GLOBAL: Get All Settings** — [Dev Mode ONLY] request a full settings refresh from the device (also creates a device JSON schema file if one doesn't exist yet)

Select the device action by model prefix (e.g. `[Model348] Button Mode`), choose the channel and value, and apply.

---

#### Feedbacks

Each setting also has one or two feedback types:

- **Value feedback** — returns the current numeric value; optionally displays the choice label. Use with a variable text overlay.
- **Boolean feedback** — available for On/Off settings; returns true when the setting is in the "On" state. Use for button colouring.

---

#### Variables

The module exposes Companion variables containing information about the connected device.

---

#### Troubleshooting

- **Device is missing from the dropdown** — if it was powered on after the scan ended, close and reopen the configuration panel to start another scan. Check that the Companion host is on the same Dante network segment and can receive multicast UDP traffic.
- **Status shows "Model mismatch"** — the device at the configured IP is a different model than selected. Correct the model in configuration.
- **Actions are greyed out / not listed** — the device JSON schema has not been created yet. Add a **GLOBAL: Get All Settings** action and trigger it once to generate the schema.
- **Commands are blocked** — the device IP is not authorized. Check that the IP and model match, or switch to Auto mode and select the device from the dropdown.

---

Bugs and feature requests: [https://discourse.checkcheckonetwo.com/c/stream-deck-companion/studio-technologies-dante-module/36](https://discourse.checkcheckonetwo.com/c/stream-deck-companion/studio-technologies-dante-module/36)
