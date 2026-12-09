import * as THREE from "three";

// A cheap, deliberately distinct silhouette, never a real car: no collision, lights, sound, or smoke.
export function createGhostView(scene) {
	const root = new THREE.Group();
	root.name = "last-run-ghost";
	root.visible = false;
	const shell = new THREE.MeshBasicMaterial({ color: 0x78d9f4, transparent: true, opacity: 0.23, depthWrite: false });
	const roof = new THREE.MeshBasicMaterial({ color: 0x9ee8ff, transparent: true, opacity: 0.32, depthWrite: false });
	const tail = new THREE.MeshBasicMaterial({ color: 0xc9f1ff, transparent: true, opacity: 0.6, depthWrite: false });
	const addBox = (width, height, length, y, z, material) => {
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), material);
		mesh.position.set(0, y, z);
		root.add(mesh);
	};
	addBox(1.82, 0.38, 3.96, 0, 0, shell);
	addBox(1.42, 0.38, 1.78, 0.33, 0.22, roof);
	addBox(1.42, 0.08, 0.04, 0.02, 1.99, tail);
	scene.add(root);
	const q = new THREE.Quaternion();
	const mix = THREE.MathUtils.lerp;
	return (frame) => {
		root.visible = !!frame;
		if (!frame) return;
		const { from, to, blend } = frame;
		root.position.set(mix(from[1], to[1], blend), mix(from[2], to[2], blend), mix(from[3], to[3], blend));
		root.quaternion.set(from[4], from[5], from[6], from[7]).normalize();
		q.set(to[4], to[5], to[6], to[7]).normalize();
		root.quaternion.slerp(q, blend);
	};
}
