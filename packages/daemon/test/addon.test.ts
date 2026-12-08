import { describe, expect, it } from 'vitest';
import { optionsToEnv } from '../src/addon.js';

describe('add-on options', () => {
  it('maps the options and takes MQTT from the Supervisor service', () => {
    const env = optionsToEnv(
      { lupusec_host: '192.168.1.5', lupusec_password: 'pw', controls: ['switch', 'lock'], poll_interval: 3, nuki_door_links: '' },
      { host: 'core-mosquitto', port: 1883, username: 'addons', password: 'x' },
    );
    expect(env).toMatchObject({
      LUPUSEC_HOST: '192.168.1.5', LUPUSEC_PASSWORD: 'pw', LUPUSEC_POLL_INTERVAL: '3', CONTROLS: 'switch,lock',
      MQTT_URL: 'mqtt://core-mosquitto:1883', MQTT_USERNAME: 'addons', MQTT_PASSWORD: 'x',
    });
    expect(env).not.toHaveProperty('NUKI_DOOR_LINKS');
  });

  it('an empty controls list means read only', () => {
    expect(optionsToEnv({ controls: [] }).CONTROLS).toBe('');
  });

  it('own MQTT settings win over the service', () => {
    const env = optionsToEnv({ mqtt_host: 'broker', mqtt_port: 8883, mqtt_username: 'u' }, { host: 'core-mosquitto', port: 1883, username: 'addons', password: 'x' });
    expect(env).toMatchObject({ MQTT_URL: 'mqtt://broker:8883', MQTT_USERNAME: 'u' });
    expect(env).not.toHaveProperty('MQTT_PASSWORD');
  });
});
