import { test } from "node:test";
import assert from "node:assert/strict";
import { createGarageState, currentRows, picked, saveData, stepOption } from "../src/garageState.js";
import { createLastRunGhost, ghostFrameAt, validGhost } from "../src/lastRunGhost.js";

const car = (x) => ({ pos: [x, 0.75, 5], quat: [0, 0, 0, 1] });
const replay = (x) => [[0, x, 0.75, 5, 0, 0, 0, 1], [1, x + 10, 0.75, 6, 0, 1, 0, 0]];
function rig(enabled = true, stored = new Map()) {
	const writes = [], draws = [];
	const ghost = createLastRunGhost({
		enabled,
		read: (map) => stored.get(map),
		write: (map, poses) => { writes.push(map); stored.set(map, poses); },
		draw: (pose) => draws.push(pose),
	});
	return { ghost, draws, writes, stored };
}

test("last-run ghost is opt-in and uses the ordinary Garage Game setting", () => {
	const defaultState = createGarageState();
	assert.equal(picked(defaultState, "ghost").id, "off");
	defaultState.tab = 3;
	assert.ok(currentRows(defaultState).includes("ghost"));
	stepOption(defaultState, "ghost", 1);
	assert.equal(picked(createGarageState(saveData(defaultState)), "ghost").id, "on");
	const { ghost, writes, draws } = rig(false, new Map([["yard", replay(5)]]));
	ghost.start("yard", car(0));
	ghost.frame(0.4, car(4));
	ghost.finish(1, car(10));
	assert.deepEqual(writes, []);
	assert.deepEqual(draws, []);
});

test("a slower completed lap replaces the best, without replaying itself or mixing maps", () => {
	const { ghost, stored, draws, writes } = rig(true, new Map([["yard", replay(5)], ["touge", replay(100)]]));
	ghost.start("yard", car(0));
	assert.equal(draws.at(-1).from[1], 5);
	ghost.frame(0.5, car(20));
	assert.equal(draws.at(-1).blend, 0.5);
	ghost.frame(1.5, car(50));
	assert.equal(draws.at(-1), null, "the faster old clip is over");
	ghost.finish(2, car(80));
	assert.equal(stored.get("yard").at(-1)[0], 2);
	assert.deepEqual(writes, ["yard"]);
	ghost.start("touge", car(0));
	assert.equal(draws.at(-1).from[1], 100);
	ghost.start("yard", car(0));
	assert.equal(draws.at(-1).from[1], 0);
	ghost.frame(0.4, car(8));
	assert.ok(draws.at(-1).blend > 0);
});

test("an aborted or overlong run cannot replace the saved valid ghost", () => {
	const { ghost, stored, draws, writes } = rig(true, new Map([["yard", replay(9)]]));
	ghost.start("yard", car(0));
	ghost.cancel();
	assert.equal(draws.at(-1), null);
	ghost.finish(4, car(8));
	ghost.start("yard", car(0));
	ghost.frame(301, car(1));
	ghost.finish(301, car(2));
	assert.deepEqual(writes, []);
	assert.equal(stored.get("yard")[0][1], 9);
});

test("corrupt or oversized poses aren't used and old progress keys aren't involved", () => {
	assert.ok(validGhost(replay(1)));
	assert.equal(validGhost([[0, 2], [1, 2]]), null);
	assert.equal(validGhost([replay(0)[0], [0, 1, 2, 3, 0, 0, 0, 1]]), null);
	assert.equal(validGhost([replay(0)[0], [1, Infinity, 2, 3, 0, 0, 0, 1]]), null);
	assert.equal(validGhost(Array(3300).fill(replay(0)[0])), null);
	assert.equal(ghostFrameAt(replay(1), -0.1), null);
	assert.equal(ghostFrameAt(replay(1), 1.1), null);
});
