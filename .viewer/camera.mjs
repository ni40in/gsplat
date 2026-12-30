// Map an optional up vector to Y+ in the same space as the input camera.
// SuperSplat positions and targets are (-x, -y, +z) relative to PLY.
import { readFileSync, writeFileSync } from 'node:fs';
import { defaultSettings, validateSettings } from '@playcanvas/splat-transform/viewer-settings';
import { Quat, Vec3 } from 'playcanvas';

const [cameraPath, settingsPath] = process.argv.slice(2);
const {position, target, fov, up = [0,1,0]} = JSON.parse(readFileSync(cameraPath, 'utf8'));
for (const v of [position, target, up]) {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) {
        throw Error('Each camera vector needs exactly three finite numbers');
    }
}
if (!Math.hypot(...up) || new Vec3(position).equals(new Vec3(target))) {
    throw Error('Camera up and gaze vectors must be nonzero');
}
const [x,y,z] = up;
const yz = Math.hypot(y,z);
const euler = [(yz ? Math.atan2(-z,y) : 0) * 180/Math.PI, 0, Math.atan2(x,yz) * 180/Math.PI];
const rotation = new Quat().setFromEulerAngles(...euler);
const level = v => rotation.transformVector(new Vec3(v)).toArray();
const settings = defaultSettings();
settings.cameras = [{initial: {position: level(position), target: level(target), fov}}];
validateSettings(settings);
writeFileSync(settingsPath, JSON.stringify(settings));
console.log(euler.join(','));
