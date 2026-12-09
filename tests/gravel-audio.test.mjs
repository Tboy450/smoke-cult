import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSound } from '../src/sound.js';

function fakeAudio() {
  let context;
  const param = (value = 0) => ({ value, setTargetAtTime(next) { this.value = next; } });
  const node = () => ({ outputs: [], connect(target) { this.outputs.push(target); return target; }, start() {} });
  const sound = createSound({
    events: new EventTarget(),
    doc: new EventTarget(),
    AudioContextClass: class {
      constructor() {
        context = this;
        this.gains = [];
        this.destination = node();
        this.state = 'running';
        this.currentTime = 0;
        this.sampleRate = 800;
      }
      createGain() { const n = { ...node(), gain: param(1) }; this.gains.push(n); return n; }
      createOscillator() { return { ...node(), frequency: param() }; }
      createBiquadFilter() { return { ...node(), frequency: param(), Q: param() }; }
      createBufferSource() { return node(); }
      createBuffer(_, size) { return { getChannelData: () => new Float32Array(size) }; }
      resume() { this.state = 'running'; return Promise.resolve(); }
      suspend() { this.state = 'suspended'; return Promise.resolve(); }
    },
  });
  sound.unlock();
  const [master, , squeal, gravel] = context.gains;
  return { sound, context, master, squeal, gravel };
}

const world = { gripAt: (x) => x < 0 ? 0.72 : 1 };
const car = (speed, contacts) => ({
  drive: 0.3,
  speed,
  forwardSpeed: speed / 2,
  wheels: contacts.map((contact, i) => ({ def: { front: i < 2 }, wheelspin: 0, slip: 6, contact })),
});
const asphalt = [1, 0, 0];
const dirt = [-1, 0, 0];

test('gravel follows individual grounded tires, leaves asphalt squeal alone, and fades when airborne', () => {
  const { sound, squeal, gravel } = fakeAudio();
  sound.update(car(18, [asphalt, asphalt, asphalt, asphalt]), 60, 12, world);
  assert.equal(gravel.gain.value, 0);
  const asphaltSqueal = squeal.gain.value;
  sound.update(car(18, [asphalt, asphalt, dirt, asphalt]), 60, 12, world);
  const oneTire = gravel.gain.value;
  assert.ok(oneTire > 0, 'one outside tire should be audible');
  assert.equal(squeal.gain.value, asphaltSqueal);
  sound.update(car(18, [dirt, dirt, dirt, dirt]), 60, 12, world);
  assert.ok(gravel.gain.value > oneTire);
  sound.update(car(18, [null, null, null, null]), 60, 12, world);
  assert.equal(gravel.gain.value, 0);
});

test('gravel gets louder with ground speed and respects idle and game mute', () => {
  const { sound, context, master, gravel } = fakeAudio();
  const contacts = [dirt, dirt, dirt, dirt];
  sound.update(car(0, contacts), 60, 12, world);
  assert.equal(gravel.gain.value, 0);
  sound.update(car(4, contacts), 60, 12, world);
  const slow = gravel.gain.value;
  sound.update(car(14, contacts), 60, 12, world);
  assert.ok(slow > 0 && gravel.gain.value > slow);
  assert.deepEqual(gravel.outputs, [master]);
  sound.setEnabled(false);
  assert.equal(master.gain.value, 0);
  assert.equal(context.state, 'suspended');
  sound.idle();
  assert.equal(gravel.gain.value, 0);
});
