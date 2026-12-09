// Local, noninteractive replay of the last valid timed run on each map.
const SAMPLE_INTERVAL = 0.1;
const MAX_DURATION = 300;
const STRIDE = 8;
const MAX_SAMPLES = Math.ceil(MAX_DURATION / SAMPLE_INTERVAL) + 2;
const round = (n) => Math.round(n * 1000) / 1000;
const sample = (time, car) => [round(time), ...car.pos.map(round), ...car.quat.map(round)];

export function validGhost(samples) {
	if (!Array.isArray(samples) || samples.length < 2 || samples.length > MAX_SAMPLES || samples[0]?.[0] !== 0) return null;
	let previous = -1;
	for (const pose of samples) {
		if (!Array.isArray(pose) || pose.length !== STRIDE || !pose.every(Number.isFinite) ||
			pose[0] <= previous || pose[0] > MAX_DURATION ||
			Math.max(...pose.slice(1, 4).map(Math.abs)) > 10000) return null;
		const norm = Math.hypot(...pose.slice(4));
		if (norm < 0.98 || norm > 1.02) return null;
		previous = pose[0];
	}
	return samples;
}

// The caller renders between these poses. The ghost disappears after the old run finishes.
export function ghostFrameAt(samples, elapsed) {
	if (!samples || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > samples.at(-1)[0]) return null;
	let lo = 0, hi = samples.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (samples[mid][0] <= elapsed) lo = mid;
		else hi = mid;
	}
	const from = samples[lo], to = samples[hi];
	return { from, to, blend: (elapsed - from[0]) / (to[0] - from[0]) };
}

export function createLastRunGhost({ read, write, draw, enabled = false }) {
	const cache = new Map();
	let current = null;
	let visible = false;
	function hide() {
		if (visible) draw(null);
		visible = false;
	}
	function cancel() {
		current = null;
		hide();
	}
	function show(frame) {
		if (!frame) return hide();
		draw(frame);
		visible = true;
	}
	return {
		setEnabled(on) {
			if (enabled !== on) cancel();
			enabled = on;
		},
		cancel,
		start(map, car) {
			cancel();
			if (!enabled) return;
			if (!cache.has(map)) cache.set(map, validGhost(read(map)));
			current = { map, replay: cache.get(map), samples: [sample(0, car)] };
			show(ghostFrameAt(current.replay, 0));
		},
		frame(time, car) {
			if (!current) return;
			if (!Number.isFinite(time) || time > MAX_DURATION) return cancel();
			const samples = current.samples;
			if (time - samples.at(-1)[0] >= SAMPLE_INTERVAL) samples.push(sample(time, car));
			show(ghostFrameAt(current.replay, time));
		},
		finish(time, car) {
			if (!current) return;
			const { map, samples } = current;
			cancel();
			if (!Number.isFinite(time) || time <= 0 || time > MAX_DURATION) return;
			const final = sample(time, car);
			if (final[0] <= samples.at(-1)[0]) samples[samples.length - 1] = final;
			else samples.push(final);
			if (!validGhost(samples)) return;
			cache.set(map, samples);
			write(map, samples);
		},
	};
}
