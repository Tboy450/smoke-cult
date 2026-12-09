// SMOKE CULT: Rustline Yard, the garage, one car on track, chase camera, HUD and a live tuning panel.

import * as THREE from "three";
import { carById } from "./cars.js";
import { createCarModel } from "./carModel.js";
import { createDriverModel } from "./driverModel.js";
import { createEffects } from "./effects.js";
import { createGarageUi } from "./garageUi.js";
import { colorOf, createGarageState, picked, saveData, stepOption } from "./garageState.js";
import { createInput, TOUCH_LAYOUT_QUERY } from "./input.js";
import { createGhostView } from "./ghostView.js";
import { createLastRunGhost } from "./lastRunGhost.js";
import { MAPS } from "./maps.js";
import { canEnterCar, createWalker, doorSpots, stepWalker } from "./onFoot.js";
import { createCar, fitCar, placeCar, resetCar, stepCar, carAxes } from "./physics.js";
import { mergeRecords, readRecords } from "./records.js";
import { awardBonus, createScore, stepScore, finishScore, SCORE_RULES } from "./scoring.js";
import { createSound } from "./sound.js";
import { buildTougeCourse } from "./tougeCourse.js";
import { createTougeRun, stepTougeRun } from "./tougeRun.js";
import { buildTougeLift, buildTougeScenery } from "./tougeScenery.js";
import { buildTrack, collideCar, createLap, createTrackWorld, GARAGE, inGarageBay, nearestSample, resetLap, stepLap, zoneAt } from "./track.js";
import { CAR, PRESET_ORDER } from "./tuning.js";
import { createTuningPanel } from "./tuningPanel.js";
import { createTuningControls } from "./tuningUi.js";
import { createTuningExport } from "./tuningExport.js";
import { buy, carTuning, createProgress, earn, levelsFor } from "./upgrades.js";
import { buildYard, FIGURE_EIGHT_CONES } from "./yard.js";

const PHYSICS_DT = 1 / 240;
const WALL_HIT = 3.5; // m/s into a wall that ends a combo; anything softer is a scrape
const CLIP_ANGLE = 20;
const SAVE_KEY = "smoke-cult-garage";
const PROGRESS_KEY = "smoke-cult-progress";
const RECORDS_KEY = "smoke-cult-records-v1";
const TOUGE_RECORDS_KEY = "smoke-cult-cinder-pass-records-v2";
const LIFT_SECONDS = 12;
const BAY_SPEED = 7; // m/s: slow to this in the Smokehouse bay and the garage opens
const tuning = { ...CAR };

// --- renderer, scene, light ---
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.getElementById("app").appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x8a4a78, 130, 680);
scene.add(new THREE.HemisphereLight(0xffd6f0, 0x46323c, 1.7));
const sun = new THREE.DirectionalLight(0xffc890, 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 1, far: 170 });
scene.add(sun, sun.target);

const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 1500);

// --- the yard ---
const track = buildTrack();
const yardWorld = createTrackWorld(track);
const course = buildTougeCourse();
const yard = buildYard(scene, renderer, track);
let world = yardWorld;
let onTouge = false;
let tougeScenery;
let tougeRun;
let liftRig;
let liftTravel = null;

const coneGeo = new THREE.ConeGeometry(0.22, 0.7, 16).translate(0, 0.35, 0);
const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a10, roughness: 0.6 });
const cones = [];
function cone(x, z) {
	const mesh = new THREE.Mesh(coneGeo, coneMat);
	mesh.position.set(x, 0, z);
	mesh.castShadow = true;
	yard.group.add(mesh);
	cones.push({ mesh, home: new THREE.Vector3(x, 0, z), vel: new THREE.Vector3(), spin: new THREE.Vector3(), hit: false });
}
for (const [x, z] of FIGURE_EIGHT_CONES) cone(x, z);
for (let i = 0; i < 10; i++) cone(62, -34 + i * 12.5); // slalom
for (let i = 0; i < 16; i++) {
	const a = (i / 16) * Math.PI * 2;
	cone(-72 + Math.cos(a) * 20, 17 + Math.sin(a) * 20); // donut circle
}
function resetCones() {
	for (const c of cones) {
		c.hit = false;
		c.mesh.position.copy(c.home);
		c.mesh.rotation.set(0, 0, 0);
	}
}

// --- car ---
const car = createCar(tuning, [track.spawn.x, 1, track.spawn.z], track.spawn.yaw);
const score = createScore();
const lap = createLap();
const model = createCarModel(scene, tuning);
const driver = createDriverModel(scene);
const effects = createEffects(scene);

// --- HUD ---
const $ = (id) => document.getElementById(id);
const HINTS = {
	keyboard: "W gas · S brake/reverse · A/D steer · SPACE handbrake · F exit car · T assist · R reset · C camera · G garage · H combo box · TAB tuning · M sound",
	gamepad: "RT gas · LT brake/reverse · Left stick steer · A/X handbrake · RB exit car · D-pad ↑ assist · D-pad ↓ reset · Y camera · Menu garage · View tuning",
	touch: "Drag left side to steer · GAS / BRAKE / HB on the right",
};
const WALK_HINTS = {
	keyboard: "ON FOOT · WASD walk · Shift jog · F get in at a door · R return to car",
	gamepad: "ON FOOT · Left stick walk · A/X jog · RB get in at a door · D-pad ↓ return to car",
	touch: "ON FOOT · Drag left side to walk · Hold JOG to move faster",
};
const touchLayout = matchMedia(TOUCH_LAYOUT_QUERY);
const syncTouchLayout = () => document.body.classList.toggle("touch", touchLayout.matches);
syncTouchLayout();
touchLayout.addEventListener("change", syncTouchLayout);

function loadSaved(key) {
	try {
		return JSON.parse(localStorage.getItem(key));
	} catch {
		return null;
	}
}
function save(key, data) {
	try {
		localStorage.setItem(key, JSON.stringify(data));
	} catch {
		// Private windows can refuse storage. The game works the same, it just won't remember.
	}
}
const saveGarage = () => save(SAVE_KEY, saveData(garage));
const saveProgress = () => save(PROGRESS_KEY, progress);
const garage = createGarageState(loadSaved(SAVE_KEY), touchLayout.matches);
const progress = createProgress(loadSaved(PROGRESS_KEY));
const ghost = createLastRunGhost({
	read: (map) => loadSaved(`smoke-cult-last-run-ghost-v1-${map}`),
	write: (map, poses) => save(`smoke-cult-last-run-ghost-v1-${map}`, poses),
	draw: createGhostView(scene),
	enabled: picked(garage, "ghost").id === "on",
});
let records = readRecords(loadSaved(RECORDS_KEY));
let tougeRecords = readRecords(loadSaved(TOUGE_RECORDS_KEY) ?? { combo: loadSaved("smoke-cult-cinder-pass-records-v1")?.combo });
function applyRecords() {
	score.best = onTouge ? tougeRecords.combo : records.combo;
	lap.best = records.lapTime;
	lap.bestScore = records.lapPoints;
}
applyRecords();

function savePersonalBests(result) {
	if (onTouge) {
		const current = readRecords({ combo: score.best, lapTime: result?.time, lapPoints: result?.score });
		const best = mergeRecords(tougeRecords, current);
		if (best.combo === tougeRecords.combo && best.lapTime === tougeRecords.lapTime && best.lapPoints === tougeRecords.lapPoints) return;
		tougeRecords = mergeRecords(best, readRecords(loadSaved(TOUGE_RECORDS_KEY)));
		applyRecords();
		save(TOUGE_RECORDS_KEY, tougeRecords);
		return;
	}
	if (score.best === records.combo && lap.best === records.lapTime && lap.bestScore === records.lapPoints) return;
	const current = readRecords({ combo: score.best, lapTime: lap.best, lapPoints: lap.bestScore });
	// Retain any better records another tab wrote since this one opened.
	records = mergeRecords(mergeRecords(records, current), readRecords(loadSaved(RECORDS_KEY)));
	applyRecords();
	save(RECORDS_KEY, records);
}
// Sound itself starts on the first real tap or key press. Starting it any earlier is what phones refuse.
const sound = createSound({ enabled: picked(garage, "sound").id === "on" });

let mode = "garage";
let walker;
let parkedDoors;
let seatTransition = null;
const SEAT_TRANSITION = 0.3;
const STILL = { x: 0, z: 0, jog: false };
let cameraMode = 0; // 0 chase, 1 low drift cam, 2 hood
const CAMERA_NAMES = ["Chase", "Drift cam", "Hood"];
const cycle = (list, current) => list[(list.indexOf(current) + 1) % list.length];
const tuningPanel = createTuningPanel($("tune"), $("tune-close"));

function fitView() {
	camera.aspect = innerWidth / innerHeight;
	renderer.setSize(innerWidth, innerHeight);
	// In the garage, slide the picture so the car sits clear of the menu.
	if (mode !== "garage") camera.clearViewOffset();
	else if (innerWidth > innerHeight) camera.setViewOffset(innerWidth, innerHeight, -innerWidth * 0.17, 0, innerWidth, innerHeight);
	else camera.setViewOffset(innerWidth, innerHeight, 0, innerHeight * 0.24, innerWidth, innerHeight);
	camera.updateProjectionMatrix();
}
addEventListener("resize", fitView);

// Banked points go into the bank to spend on upgrades. Lost combos pay nothing.
let paidTotal = 0;
function payBanked() {
	if (score.total <= paidTotal) return;
	earn(progress, score.total - paidTotal);
	paidTotal = score.total;
	saveProgress();
	savePersonalBests();
}

function activateMap(map) {
	ghost.cancel();
	const mountain = map.id === "touge";
	if (mountain && !tougeScenery) {
		tougeScenery = buildTougeScenery(course);
		liftRig = buildTougeLift(course, tougeScenery);
		scene.add(tougeScenery);
	}
	liftTravel = null;
	if (mountain) liftRig.move(0);
	onTouge = mountain;
	world = mountain ? course.world : yardWorld;
	yard.group.visible = !mountain;
	if (tougeScenery) tougeScenery.visible = mountain;
	scene.background = mountain ? new THREE.Color(0x20263e) : null;
	scene.fog.color.setHex(mountain ? 0x66768f : 0x8a4a78);
	scene.fog.far = mountain ? 560 : 680;
	$("route-name").textContent = map.name;
	$("route-progress").hidden = !mountain;
	$("return-tools").hidden = !mountain;
	$("lift-return").hidden = true;
	$("wrong-way").style.display = "none";
	flashTimer = 0;
	$("flash").textContent = "";
	$("flash").style.opacity = 0;
	applyRecords();
	effects.clear();
	rebuildMinimap();
}

function restartTouge(spot = course.spawn, message = "CROSS START TO BEGIN") {
	ghost.cancel();
	if (liftTravel !== null) liftRig.move(0);
	liftTravel = null;
	placeCar(car, spot.x, spot.z, spot.yaw);
	car.pos[1] = spot.y + 1;
	tougeRun = createTougeRun(course, spot);
	$("route-progress").value = 0;
	$("vehicle-action").hidden = false;
	effects.clear();
	resetChaseView(spot, spot.y);
	flash(message);
}

function atLiftBase() {
	const { x, z } = course.baseSpawn;
	return onTouge && mode === "drive" && liftTravel === null && Math.hypot(car.pos[0] - x, car.pos[2] - z) < 22;
}

function boardLift() {
	if (!atLiftBase() || car.speed >= 8) return;
	ghost.cancel();
	finishScore(score, "Boarded the lift");
	const position = liftRig.move(0);
	placeCar(car, position.x, position.z, course.baseSpawn.yaw);
	car.pos[1] = position.y + 0.8;
	liftTravel = 0;
	$("vehicle-action").hidden = true;
	$("lift-return").hidden = true;
	$("route-progress").value = 0;
	$("lap-line").textContent = "Riding the lift to the summit";
	$("angle").textContent = "";
	$("angle-bar").style.width = "0";
	$("speed").textContent = "0";
	$("unit").textContent = "SUMMIT LIFT";
	effects.clear();
	flash("SUMMIT LIFT");
}

function teleportSummit() {
	if (!onTouge || mode !== "drive") return;
	finishScore(score, "Returned to summit");
	restartTouge(course.spawn, "SUMMIT · CROSS START TO BEGIN");
}

function openGarage() {
	if (mode === "garage") return;
	finishScore(score, "Back to garage", true);
	payBanked();
	setMode("garage");
	activateMap(MAPS[0]);
	yard.garage.setLit(true);
	garageUi.render();
	fitView();
}

let bayArmed = true;
function checkBay() {
	if (!inGarageBay(car.pos[0], car.pos[2])) bayArmed = true;
	else if (bayArmed && car.speed < BAY_SPEED) openGarage();
}

function leaveGarage() {
	setMode("drive");
	yard.garage.setLit(false);
	saveGarage();
	activateMap(picked(garage, "map"));
	spawnSession(picked(garage, "spawn"));
	fitView();
}

function spawnSession(spawn) {
	const spot = spawn.position({ track, course });
	if (onTouge) {
		restartTouge(spot, spawn.message);
		return;
	}
	placeCar(car, spot.x, spot.z, spot.yaw);
	bayArmed = false; // leaving the bay shouldn't reopen the garage
	resetLap(lap, track, car.pos[0], car.pos[2]);
	resetCones();
	resetChaseView(spot);
}

function resetChaseView(spot, ground = 0) {
	const { look } = carAxes(car);
	camPos.set(spot.x - look[0] * 7, ground + 3, spot.z - look[2] * 7);
	camLook.set(spot.x, ground + 0.6, spot.z);
}

function setMode(next) {
	if (next !== "drive") ghost.cancel();
	mode = next;
	const onFoot = mode === "walk";
	document.body.classList.toggle("garage", mode === "garage");
	document.body.classList.toggle("on-foot", onFoot);
	driver.root.visible = onFoot;
	model.setDriverVisible(!onFoot);
	$("vehicle-action").hidden = mode === "garage";
	$("vehicle-action").textContent = onFoot ? "GET IN" : "EXIT CAR";
	$("vehicle-action").title = onFoot ? "Get in near a door · F or RB" : "Exit when stopped · F or RB";
	$("touch-hb").textContent = onFoot ? "JOG" : "HB";
	$("touch-reset").textContent = onFoot ? "CAR" : "RESET";
	if (onFoot && $("tune").classList.contains("open")) tuningPanel.toggle();
	if (!onFoot) seatTransition = null;
	input.clearTouch();
}

function resetWalker() {
	walker = createWalker(parkedDoors[0]);
	driver.update(walker, 0);
	updateWalkCamera(0, true);
}

function interactWithCar() {
	if (mode === "garage" || liftTravel !== null || seatTransition) return;
	if (mode === "walk") {
		if (!canEnterCar(walker, parkedDoors, world)) {
			flash("WALK UP TO A CAR DOOR");
			return;
		}
		seatTransition = { entering: true, elapsed: 0 };
		return;
	}
	if (!car.grounded || Math.hypot(...car.vel) > 1 || carAxes(car).up[1] < 0.8) {
		flash("STOP ON YOUR WHEELS TO EXIT");
		return;
	}
	parkedDoors = doorSpots(car, world, currentCar().seatZ);
	if (!parkedDoors.length) {
		flash("LEAVE ROOM BESIDE A DOOR");
		return;
	}
	finishScore(score, "Parked", true);
	payBanked();
	if (!onTouge) resetLap(lap, track, car.pos[0], car.pos[2]);
	else if (tougeRun.status === "running") {
		tougeRun.status = "invalid";
		tougeRun.reason = "Left the car";
	}
	car.vel.fill(0);
	car.angVel.fill(0);
	car.speed = car.forwardSpeed = car.driftAngle = car.drive = 0;
	car.burnout = false;
	for (const wheel of car.wheels) wheel.slip = wheel.wheelspin = 0;
	$("wrong-way").style.display = "none";
	setMode("walk");
	resetWalker();
	seatTransition = { entering: false, elapsed: 0 };
	flash("ON FOOT");
}

const input = createInput({
	onPreset: () => {
		finishScore(score, "Assist changed");
		car.preset = cycle(PRESET_ORDER, car.preset);
		syncPresetButtons();
	},
	onReset: () => {
		if (mode === "garage") return;
		if (mode === "walk") { seatTransition = null; resetWalker(); return; }
		if (onTouge) { teleportSummit(); return; }
		ghost.cancel();
		finishScore(score, "Car reset");
		// Near the road, go back onto it facing the right way. Anywhere else, just get back on your wheels.
		const near = nearestSample(track, car.pos[0], car.pos[2]);
		if (near.distance < 40) {
			const p = track.samples[near.index];
			placeCar(car, p.x, p.z, Math.atan2(-p.tx, -p.tz));
		} else {
			resetCar(car, tuning);
		}
		resetLap(lap, track, car.pos[0], car.pos[2]);
		effects.clear();
		resetCones();
	},
	onCamera: () => {
		if (mode !== "drive") return;
		cameraMode = (cameraMode + 1) % CAMERA_NAMES.length;
		flash(CAMERA_NAMES[cameraMode]);
	},
	onTune: () => { if (mode !== "walk") tuningPanel.toggle(); },
	onMute: toggleSound,
	onController: (standard) => {
		sound.unlock();
		flash(standard ? "Controller connected" : "Controller connected (basic mode)");
	},
	onGarage: openGarage,
	onCombo: toggleComboBox,
	onLift: boardLift,
	onInteract: interactWithCar,
	isMenuOpen: () => mode === "garage",
	onMenu: (dx, dy, action) => {
		sound.unlock();
		if (action === "tab") garageUi.tab(dx);
		else if (action === "confirm" && garageUi.confirm()) leaveGarage();
		else if (action === "back" && garageUi.back()) leaveGarage();
		else if (!action) garageUi.move(dx, dy);
	},
	// The open panel covers the touch controls. Keyboard and controller keep driving so changes can be felt live.
	isTouchBlocked: () => $("tune").classList.contains("open"),
});

let flashTimer = 0;
function flash(text, duration = 1.4) {
	$("flash").textContent = text;
	$("flash").style.opacity = 1;
	flashTimer = duration;
}

// --- tuning panel ---
const tuningControls = createTuningControls($("tune-rows"), Array.from(document.querySelectorAll("#tune-tabs button")), tuning);
function syncTuningSliders() {
	tuningControls.sync();
}
function syncPresetButtons() {
	for (const b of document.querySelectorAll("#tune-presets button")) b.classList.toggle("on", b.dataset.preset === car.preset);
}
for (const name of PRESET_ORDER) {
	const b = document.createElement("button");
	b.textContent = name;
	b.dataset.preset = name;
	b.addEventListener("click", () => {
		if (car.preset !== name) finishScore(score, "Assist changed");
		car.preset = name;
		syncPresetButtons();
	});
	$("tune-presets").appendChild(b);
}
syncPresetButtons();
$("tune-reset").addEventListener("click", () => {
	Object.assign(tuning, baseTuning());
	syncTuningSliders();
});
createTuningExport($("tune"), () => tuning, {
	filename: () => `smoke-cult-${currentCar().id}-tuning.json`,
});

// --- garage ---
const currentCar = () => carById(picked(garage, "car").id);
// The car's numbers, including everything bought for it.
function baseTuning() {
	const def = currentCar();
	return carTuning(CAR, def.tuning, levelsFor(progress, def.id));
}
function applyLook() {
	model.setLook({ paint: colorOf(garage, "paint"), rims: colorOf(garage, "rims"), decal: colorOf(garage, "decalColor"), glow: picked(garage, "glow").color });
	effects.setSmokeColor(picked(garage, "smoke").color);
}
function buildCarModel() {
	model.setCar(currentCar(), { kit: picked(garage, "kit").id, wheels: picked(garage, "wheels").id, decal: picked(garage, "decal").id });
	model.setDriverVisible(mode !== "walk");
	applyLook();
}
function applyCar() {
	const def = currentCar();
	Object.assign(tuning, baseTuning());
	syncTuningSliders();
	fitCar(car, tuning, def.wheels, def.body);
	buildCarModel();
}
function applyComboBox() {
	const small = picked(garage, "combo").id === "small";
	$("score-box").classList.toggle("small", small);
	$("combo-toggle").textContent = small ? "+" : "–";
	const label = small ? "Expand score and lap panel" : "Minimize score and lap panel";
	$("combo-toggle").setAttribute("aria-label", label);
	$("combo-toggle").setAttribute("aria-expanded", String(!small));
	$("combo-toggle").title = label;
}
function toggleComboBox() {
	stepOption(garage, "combo", 1);
	applyComboBox();
	saveGarage();
	garageUi.render();
}
function showSoundButton() {
	const on = picked(garage, "sound").id === "on";
	$("sound-btn").textContent = on ? "SOUND ON" : "SOUND OFF";
	$("sound-btn").classList.toggle("off", !on);
}
function applySound() {
	sound.setEnabled(picked(garage, "sound").id === "on");
	showSoundButton();
}
function toggleSound() {
	stepOption(garage, "sound", 1);
	applySound();
	saveGarage();
	garageUi.render();
	flash(sound.enabled ? "Sound on" : "Sound off");
}
function applyGraphics() {
	const low = picked(garage, "graphics").id === "low";
	renderer.setPixelRatio(low ? 1 : Math.min(devicePixelRatio, 2));
	renderer.setSize(innerWidth, innerHeight);
	sun.castShadow = !low;
}
const garageUi = createGarageUi($("garage"), garage, progress, {
	onChange: (key) => {
		if (key === "car") applyCar();
		else if (key === "kit" || key === "wheels" || key === "decal") buildCarModel();
		else if (key === "graphics") applyGraphics();
		else if (key === "sound") applySound();
		else if (key === "ghost") ghost.setEnabled(picked(garage, "ghost").id === "on");
		else if (["paint", "rims", "decalColor", "glow", "smoke"].includes(key)) applyLook();
		saveGarage();
	},
	onDrive: leaveGarage,
	onBuy: (partId) => {
		const result = buy(progress, currentCar().id, partId);
		if (result.ok) {
			saveProgress();
			applyCar();
		}
		return result;
	},
});
applyCar();
applyGraphics();
showSoundButton();
applyComboBox();
garageUi.render();
$("sound-btn").addEventListener("click", toggleSound);
$("combo-toggle").addEventListener("click", toggleComboBox);
$("summit-return").addEventListener("click", teleportSummit);
$("lift-return").addEventListener("click", boardLift);

// --- minimap: the road is drawn once, then only the dot moves ---
const map = $("minimap");
const mapContext = map.getContext("2d");
const MAP_PAD = 8;
const mapBase = document.createElement("canvas");
mapBase.width = mapBase.height = map.width;
let mapScale, mapCenterX, mapCenterZ;
const toMap = (x, z) => [map.width / 2 + (x - mapCenterX) * mapScale, map.height / 2 + (z - mapCenterZ) * mapScale];
function rebuildMinimap() {
	const samples = onTouge ? course.samples : track.samples;
	const bounds = onTouge ? [...samples, course.lift.base, course.lift.summit] : samples;
	const xs = bounds.map((p) => p.x);
	const zs = bounds.map((p) => p.z);
	const minX = Math.min(...xs), maxX = Math.max(...xs);
	const minZ = Math.min(...zs), maxZ = Math.max(...zs);
	mapCenterX = (minX + maxX) / 2;
	mapCenterZ = (minZ + maxZ) / 2;
	mapScale = (map.width - MAP_PAD * 2) / Math.max(maxX - minX, maxZ - minZ);
	const g = mapBase.getContext("2d");
	g.clearRect(0, 0, mapBase.width, mapBase.height);
	const path = () => {
		g.beginPath();
		samples.forEach((p, i) => g[i ? "lineTo" : "moveTo"](...toMap(p.x, p.z)));
		if (!onTouge) g.closePath();
	};
	g.lineJoin = "round";
	g.strokeStyle = "rgba(10,4,16,0.75)";
	g.lineWidth = 9;
	path();
	g.stroke();
	g.strokeStyle = "#e8e4ee";
	g.lineWidth = 4;
	path();
	g.stroke();
	if (onTouge) {
		const { base, summit } = course.lift;
		g.beginPath();
		g.setLineDash([3, 4]);
		g.moveTo(...toMap(base.x, base.z));
		g.lineTo(...toMap(summit.x, summit.z));
		g.strokeStyle = "#71e0e488";
		g.lineWidth = 2;
		g.stroke();
		g.setLineDash([]);
		for (const station of [base, summit]) {
			const [x, z] = toMap(station.x, station.z);
			g.fillStyle = "#71e0e4";
			g.fillRect(x - 3, z - 3, 6, 6);
		}
		for (const gate of course.gates) {
			const point = course.samples[gate.index];
			const [x, z] = toMap(point.x, point.z);
			g.fillStyle = "#71e0e4";
			g.fillRect(x - 3, z - 3, 6, 6);
		}
		return;
	}
	g.fillStyle = "#ff2aa0";
	for (const zone of track.zones) {
		const [x, y] = toMap(track.samples[zone.apex].x, track.samples[zone.apex].z);
		g.beginPath();
		g.arc(x, y, 3.5, 0, Math.PI * 2);
		g.fill();
	}
	const [gx, gy] = toMap(GARAGE.x, GARAGE.z); // the Smokehouse
	g.fillStyle = "#20e0ff";
	g.fillRect(gx - 5, gy - 5, 10, 10);
}
rebuildMinimap();
function drawMinimap() {
	mapContext.clearRect(0, 0, map.width, map.height);
	mapContext.drawImage(mapBase, 0, 0);
	const next = onTouge && course.gates[tougeRun?.nextGate];
	if (next) {
		const point = course.samples[next.index];
		const [x, z] = toMap(point.x, point.z);
		mapContext.strokeStyle = "#ffd23f";
		mapContext.lineWidth = 2;
		mapContext.strokeRect(x - 6, z - 6, 12, 12);
	}
	const [parkedX, parkedY] = toMap(car.pos[0], car.pos[2]);
	if (mode === "walk") {
		mapContext.fillStyle = "#ffd23f";
		mapContext.fillRect(parkedX - 3, parkedY - 3, 6, 6);
	}
	const [x, y] = mode === "walk" ? toMap(walker.x, walker.z) : [parkedX, parkedY];
	mapContext.fillStyle = mode === "walk" ? "#ff70c0" : "#ffd23f";
	mapContext.strokeStyle = "#120818";
	mapContext.lineWidth = 2;
	mapContext.beginPath();
	mapContext.arc(x, y, 5.5, 0, Math.PI * 2);
	mapContext.fill();
	mapContext.stroke();
}

// --- camera ---
const camPos = new THREE.Vector3(track.spawn.x, 3, track.spawn.z + 7);
const camLook = new THREE.Vector3();
function updateCamera(dt) {
	const { look, up } = carAxes(car);
	const pos = new THREE.Vector3(...car.pos);
	const heading = new THREE.Vector3(look[0], 0, look[2]).normalize();
	const travel = new THREE.Vector3(car.vel[0], 0, car.vel[2]);
	// Chase cams sit behind the direction of travel, so you see the car's drift angle.
	const dir = car.forwardSpeed > 0 && travel.length() > 3 ? heading.clone().lerp(travel.normalize(), 0.65).normalize() : heading;
	let target;
	let lookAt;
	if (cameraMode === 2) {
		target = pos.clone().add(new THREE.Vector3(...up).multiplyScalar(0.75)).addScaledVector(heading, 0.2);
		lookAt = target.clone().addScaledVector(heading, 10);
		camPos.copy(target);
	} else {
		const back = cameraMode === 0 ? 6.5 : 4.8;
		const height = cameraMode === 0 ? 2.4 : 1.2;
		target = pos.clone().addScaledVector(dir, -back).add(new THREE.Vector3(0, height, 0));
		camPos.lerp(target, 1 - Math.exp(-dt * 6));
		lookAt = pos.clone().add(new THREE.Vector3(0, 0.6, 0)).addScaledVector(dir, 2);
	}
	camLook.lerp(lookAt, 1 - Math.exp(-dt * 12));
	camera.position.copy(camPos);
	camera.lookAt(camLook);
	const fov = 62 + Math.min(14, car.speed * 0.25);
	camera.fov += (fov - camera.fov) * Math.min(1, dt * 3);
	camera.updateProjectionMatrix();
	aimSun(pos.x, pos.z);
}
function aimSun(x, z) {
	const height = world.groundHeight(x, z);
	sun.position.set(x + 58, height + 62, z - 42);
	sun.target.position.set(x, height, z);
}

const walkCameraTarget = new THREE.Vector3();
const walkLookTarget = new THREE.Vector3();
function updateWalkCamera(dt, snap = false) {
	const sin = Math.sin(walker.viewYaw), cos = Math.cos(walker.viewYaw);
	const dx = 4.2 * sin + 0.55 * cos;
	const dz = 4.2 * cos - 0.55 * sin;
	let reach = 0;
	for (let step = 1; step <= 10; step++) {
		const fraction = step / 10;
		if (world.contact(walker.x + dx * fraction, walker.z + dz * fraction)) break;
		reach = fraction;
	}
	const x = walker.x + dx * reach, z = walker.z + dz * reach;
	walkCameraTarget.set(x, Math.max(walker.y, world.groundHeight(x, z)) + 2.5, z);
	walkLookTarget.set(walker.x + 0.55 * cos * reach, walker.y + 1.03, walker.z - 0.55 * sin * reach);
	const ease = snap ? 1 : 1 - Math.exp(-dt * 10);
	camPos.lerp(walkCameraTarget, ease);
	camLook.lerp(walkLookTarget, ease);
	camera.position.copy(camPos);
	camera.lookAt(camLook);
	camera.fov += (58 - camera.fov) * ease;
	camera.updateProjectionMatrix();
	aimSun(walker.x, walker.z);
}

// --- cones get knocked flying ---
function updateCones(dt) {
	const { look, right } = carAxes(car);
	const halfLength = car.body[2] / 2 + 0.2;
	const halfWidth = car.body[0] / 2 + 0.2;
	for (const c of cones) {
		const p = c.mesh.position;
		if (!c.hit) {
			const rel = [p.x - car.pos[0], 0, p.z - car.pos[2]];
			const along = rel[0] * look[0] + rel[2] * look[2];
			const across = rel[0] * right[0] + rel[2] * right[2];
			if (Math.abs(along) < halfLength && Math.abs(across) < halfWidth) {
				finishScore(score, "Cone hit");
				c.hit = true;
				c.vel.set(car.vel[0] * 0.9 + (Math.random() - 0.5) * 2, 2 + Math.random() * 2, car.vel[2] * 0.9);
				c.spin.set(Math.random() * 10, Math.random() * 6, Math.random() * 10);
			}
			continue;
		}
		if (p.y > 0 || c.vel.y > 0) {
			c.vel.y -= 9.81 * dt;
			p.addScaledVector(c.vel, dt);
			c.mesh.rotation.x += c.spin.x * dt;
			c.mesh.rotation.z += c.spin.z * dt;
			if (p.y < 0) {
				p.y = 0;
				c.vel.multiplyScalar(0.35);
				c.vel.y = Math.abs(c.vel.y) > 1 ? Math.abs(c.vel.y) * 0.3 : 0;
				c.spin.multiplyScalar(0.4);
			}
		}
	}
}

// --- laps and clip zones ---
const clock = (seconds) => {
	if (seconds === null) return "--:--.-";
	const tenths = Math.round(seconds * 10);
	return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
};
function updateLap(dt) {
	const earned = score.total + Math.floor(score.points); // a combo still running counts toward the lap
	const wasRunning = lap.running;
	const event = stepLap(lap, track, car.pos[0], car.pos[2], car.speed, dt, earned);
	if (event === "lap") ghost.finish(lap.last, car);
	if (event || (!wasRunning && lap.running)) ghost.start("yard", car);
	if (lap.running && lap.valid) ghost.frame(lap.time, car);
	else ghost.cancel();
	if (event === "lap") {
		savePersonalBests();
		flash(`LAP ${lap.lap} · ${clock(lap.last)}`);
	}
	if (event === "void") flash("Lap void · stay on the road");
	if (score.active && Math.abs(car.driftAngle) >= CLIP_ANGLE) {
		const zone = zoneAt(lap, track, car.pos[0], car.pos[2]);
		if (zone && awardBonus(score, "Clip zone +300 × multiplier", 300)) {
			lap.zonesDone.add(zone.id);
			flash("CLIP ZONE");
		}
	}
	$("wrong-way").style.display = lap.wrongWay ? "block" : "none";
	$("lap-line").textContent = lap.running
		? `LAP ${lap.lap + 1} ${clock(lap.time)} · BEST ${clock(lap.best)}${lap.bestScore ? ` · BEST LAP PTS ${lap.bestScore.toLocaleString()}` : ""}${lap.valid ? "" : " · VOID"}`
		: lap.best === null
			? "Cross the start line to time a lap"
			: `BEST TIME ${clock(lap.best)} · BEST LAP POINTS ${lap.bestScore.toLocaleString()}`;
}

function updateTouge(dt, touchedRail) {
	const earned = score.total + Math.floor(score.points);
	const event = stepTougeRun(tougeRun, course, car, dt, earned, { touchedRail, comboActive: score.active });
	if (event?.type === "start") {
		ghost.start("touge", car);
		flash("DESCENT STARTED");
	}
	if (tougeRun.status === "running") ghost.frame(tougeRun.time, car);
	if (event?.type === "checkpoint") flash(event.label.toUpperCase());
	if (event?.type === "rail" && awardBonus(score, `Clean rail drift +${event.points} × multiplier`, event.points)) flash("CLEAN RAIL DRIFT");
	if (event?.type === "void") {
		ghost.cancel();
		flash("RUN VOID · RETURN TO SUMMIT TO RETRY");
	}
	if (event?.type === "finish") {
		ghost.finish(event.time, car);
		finishScore(score, "Descent finished", true);
		savePersonalBests(event);
		flash(`FINISH · ${clock(event.time)} · ${event.score.toLocaleString()} PTS`, 3.5);
	}
	$("route-progress").value = tougeRun.progress;
	const best = tougeRecords.lapTime === null ? "" : ` · BEST ${clock(tougeRecords.lapTime)} / ${tougeRecords.lapPoints.toLocaleString()} PTS`;
	const next = course.gates[tougeRun.nextGate];
	let line = "Cross START to begin";
	if (tougeRun.status === "running") line = `${clock(tougeRun.time)} · NEXT ${next.label.toUpperCase()}`;
	if (tougeRun.status === "finished") line = `FINISH ${clock(tougeRun.time)} · ${tougeRun.score.toLocaleString()} PTS · LIFT AHEAD`;
	if (tougeRun.status === "invalid") line = `RUN VOID · ${tougeRun.reason} · RETURN TO SUMMIT`;
	if (tougeRun.status === "practice") line = "Lift Base · Ride the lift or teleport to start a timed run";
	$("lap-line").textContent = line + best;
	const liftButton = $("lift-return");
	liftButton.hidden = !atLiftBase();
	liftButton.disabled = car.speed >= 8;
	const liftLabel = liftButton.disabled ? "SLOW FOR LIFT" : "RIDE LIFT";
	if (liftButton.textContent !== liftLabel) liftButton.textContent = liftLabel;
}

// --- main loop: fixed-rate physics, render every frame ---
let accumulator = 0;
let last = performance.now();
let fpsTime = 0;
let fpsFrames = 0;
let turntable = -Math.PI / 2 - 0.7;
let sparkWait = 0;

function garageFrame(dt) {
	turntable += dt * 0.32;
	model.showParked(GARAGE.x, GARAGE.z, turntable, car);
	camera.fov = 44;
	camera.position.set(GARAGE.x + 9.5, 1.55, GARAGE.z + 2.6);
	camera.lookAt(GARAGE.x, 0.72, GARAGE.z);
	camera.updateProjectionMatrix();
	aimSun(GARAGE.x, GARAGE.z);
	sound.idle();
}

const liftHeading = new THREE.Vector3(course.lift.summit.x - course.lift.base.x, 0, course.lift.summit.z - course.lift.base.z).normalize();
const liftSide = new THREE.Vector3(-liftHeading.z, 0, liftHeading.x);
function liftFrame(dt) {
	liftTravel += dt;
	const t = Math.min(1, liftTravel / LIFT_SECONDS);
	const position = liftRig.move(t * t * (3 - 2 * t));
	if (t === 1) {
		liftTravel = null;
		restartTouge(course.spawn, "SUMMIT · CROSS START TO BEGIN");
		return;
	}
	car.pos = [position.x, position.y + 0.8, position.z];
	model.update(car);
	const side = 12 + 4 * Math.sin(Math.PI * t);
	camera.position.copy(position).addScaledVector(liftSide, side).addScaledVector(liftHeading, -5);
	camera.position.y += 5;
	camLook.copy(position).addScaledVector(liftHeading, 4);
	camera.lookAt(camLook);
	aimSun(position.x, position.z);
	sound.idle();
	drawMinimap();
}

function driveFrame(dt, controls) {
	if (liftTravel !== null) return liftFrame(dt);
	accumulator += dt;
	sparkWait -= dt;
	let touchedRail = false;
	while (accumulator >= PHYSICS_DT) {
		stepCar(car, controls, tuning, PHYSICS_DT, world);
		const hit = collideCar(car, world, tuning.Mass);
		if (hit) touchedRail = true;
		if (hit && hit.impact > 1 && sparkWait <= 0) {
			effects.sparks(hit.x, hit.z, Math.min(12, Math.ceil(hit.impact)), world.groundHeight(hit.x, hit.z));
			sparkWait = 0.06;
		}
		if (hit && hit.impact > WALL_HIT) finishScore(score, "Wall hit");
		stepScore(score, { ...car, up: carAxes(car).up[1] }, PHYSICS_DT);
		accumulator -= PHYSICS_DT;
	}
	if (car.pos.some((n) => !Number.isFinite(n)) || car.pos[1] < world.groundHeight(car.pos[0], car.pos[2]) - 20) {
		ghost.cancel();
		finishScore(score, "Car recovered");
		if (onTouge) restartTouge();
		else placeCar(car, track.spawn.x, track.spawn.z, track.spawn.yaw);
	}

	model.update(car);
	effects.update(car, dt);
	if (onTouge) updateTouge(dt, touchedRail);
	else {
		updateCones(dt);
		updateLap(dt);
	}
	payBanked();
	if (!onTouge) checkBay();
	updateCamera(dt);
	sound.update(car, tuning.TopSpeed, tuning.ReverseSpeed, world);
	drawMinimap();

	$("speed").textContent = Math.round(car.speed * 3.6);
	$("unit").textContent = car.burnout ? (car.drive < 0 ? "REVERSE BURNOUT" : "BURNOUT") : car.drive < 0 || car.forwardSpeed < -1 ? "KM/H · REVERSE" : "KM/H";
	const angle = Math.abs(car.driftAngle);
	$("angle").textContent = angle > 5 ? `${Math.round(angle)}°` : "";
	$("angle-bar").style.width = `${Math.min(100, (angle / 70) * 100)}%`;
	$("preset").textContent = car.preset;
	$("combo-score").textContent = Math.floor(score.points).toLocaleString();
	$("combo-multiplier").textContent = `×${score.multiplier.toFixed(2)}`;
	$("bank-score").textContent = progress.bank.toLocaleString();
	$("best-score").textContent = score.best.toLocaleString();
	$("combo-link").value = score.active ? 1 - score.grace / SCORE_RULES.linkTime : 0;
	$("score-box").classList.toggle("scoring", score.active);
	// A lost combo stays on screen briefly even if the next drift has already started.
	const feedback = score.resultTime > 0 && (!score.active || score.resultTime > 1.6)
		? `${score.result.banked ? "BANKED" : "LOST"} ${score.result.points.toLocaleString()} · ${score.result.reason}`
		: score.hint;
	if ($("score-feedback").textContent !== feedback) $("score-feedback").textContent = feedback;
	$("hint").textContent = HINTS[input.device];
}

function walkFrame(dt) {
	stepWalker(walker, seatTransition ? STILL : input.walk, car, world, dt);
	let crouch = 0;
	if (seatTransition) {
		seatTransition.elapsed += dt;
		const t = Math.min(1, seatTransition.elapsed / SEAT_TRANSITION);
		const eased = t * t * (3 - 2 * t);
		crouch = seatTransition.entering ? eased : 1 - eased;
		if (t === 1 && seatTransition.entering) {
			setMode("drive");
			resetChaseView({ x: car.pos[0], z: car.pos[2] }, world.groundHeight(car.pos[0], car.pos[2]));
			flash("BACK IN THE CAR");
			return;
		}
		if (t === 1) seatTransition = null;
	}
	driver.update(walker, crouch, dt);
	updateWalkCamera(dt);
	effects.update(car, dt);
	sound.idle();
	drawMinimap();
	$("hint").textContent = WALK_HINTS[input.device];
}

function updateMode(dt) {
	if (mode === "garage") garageFrame(dt);
	else if (mode === "walk") walkFrame(dt);
	else driveFrame(dt, window.sandbox.override ?? input.controls);
}

function frame(now) {
	if (document.hidden) { last = now; requestAnimationFrame(frame); return; }
	const dt = Math.min(0.1, (now - last) / 1000);
	last = now;
	input.update();
	updateMode(dt);

	if (flashTimer > 0 && (flashTimer -= dt) <= 0) $("flash").style.opacity = 0;
	fpsFrames++;
	if ((fpsTime += dt) > 0.5) {
		$("fps").textContent = `${Math.round(fpsFrames / fpsTime)} fps`;
		fpsTime = fpsFrames = 0;
	}

	renderer.render(scene, camera);
	requestAnimationFrame(frame);
}

// Runs the real drive loop without waiting for the screen, so tests work even when the page isn't being drawn.
function advance(seconds, step = 1 / 60) {
	for (let t = 0; t < seconds; t += step) {
		input.update();
		updateMode(step);
	}
}

// Debug hooks for testing from the browser console: sandbox.override = { throttle: 1, steer: 0, brake: 0, handbrake: false }
window.sandbox = { car, tuning, score, lap, track, course, get world() { return world; }, get tougeRun() { return tougeRun; }, garage, openGarage, leaveGarage, garageUi, renderer, scene, camera, advance, sound, progress, override: null };
document.body.classList.add("garage");
yard.garage.setLit(true);
fitView();
requestAnimationFrame(frame);
