// Synthetic raw rows. Field names and {WEB_MSG_*} tokens follow iobroker.lupusec v2.0.8;
// real panel output still has to be confirmed with `lupusec2ha dump`.
export const contactClosed = { id: 'RF:025b2510', type: 4, name: 'Haustür', area: 1, zone: 6, status: '{WEB_MSG_DC_CLOSE}', status_ex: '0', alarm_status: '', battery_ok: '1', tamper_ok: '1', cond_ok: '1', rssi: '{WEB_MSG_RSSI}\t9' };
export const contactOpen = { ...contactClosed, status: '{WEB_MSG_DC_OPEN}', status_ex: '1' };
export const doorbell = { id: 'RF:02e82a30', type: 9, name: 'Bewegungsmelder Flur', area: 1, zone: 8, alarm_status: 'DOORBELL', battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}9' };
export const roomSensor = { id: 'ZS:0eed01', type: 54, sname: 'Temperatur Flur OG', status: '{WEB_MSG_TS_DEGREE}\t20.52 {WEB_MSG_RH_HUMIDITY}\t46 {WEB_MSG_PRESSURE}\t1015.2 {WEB_MSG_CO2}\t931', battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}6' };
export const thermostat = { id: 'ZS:ba0e01', type: 79, name: 'Thermostat Keller Flur', status: '{WEB_MSG_TS_DEGREE} 18.25 {WEB_MSG_TRV_VALVE} 5 {WEB_MSG_TRV_SETPOINT} 18 {WEB_MSG_TRV_MANUAL}', thermo_offset: 5, battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}8' };
export const nukiUnlocked = { id: 'NK:1ba3d1e4', type: 57, name: 'Haustürschloss', nuki: 3, status: 'UNLOCKED', battery_ok: 1, tamper_ok: 1, cond_ok: 1, rssi: '{WEB_MSG_RSSI}0' };
export const hue = { id: 'ZS:2a4f01', type: 74, name: 'Hue Wohnzimmer', status: '{WEB_MSG_DIMMER_ON}', level: 80, hue: 127, sat: 254, ctemp: 300, battery_ok: 1, rssi: '{WEB_MSG_RSSI}7' };
export const powerMeter = { id: 'ZS:a61d01', type: 48, name: 'Steckdose Büro', status_ex: 1, status: '{WEB_MSG_PSM_POWER} 12.5 {WEB_MSG_POWER_METER_ENERGY} 3.25', rssi: '{WEB_MSG_RSSI}8' };
export const unknownType = { id: 'RF:99', type: 999, name: 'Mystery', battery_ok: 1, rssi: '{WEB_MSG_RSSI}5' };

export const panelCond = {
  updates: { alarm_ex: 0, dc_ex: 1, battery_ok: 1, tamper_ok: 1, interference_ok: 1, ac_activation_ok: 1, rssi: 1, sig_gsm_ok: 1 },
  forms: { pcondform1: { mode: 0 }, pcondform2: { mode: 2 } },
};
