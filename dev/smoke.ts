import { BoxGeometry, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial } from 'three';
import { createSandbox } from '../src/render/sandbox.ts';

const sb = createSandbox({ cameraPos: [4, 3, 6], target: [0, 0.5, 0] });
sb.scene.add(new HemisphereLight(0xbcd4ff, 0x443322, 1.2));
const sun = new DirectionalLight(0xffffff, 3);
sun.position.set(5, 10, 4);
sb.scene.add(sun);
const box = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xd9a400 }));
box.position.y = 0.5;
sb.scene.add(box);
sb.onFrame((dt) => void (box.rotation.y += dt));
