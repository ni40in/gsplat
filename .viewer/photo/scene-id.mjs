export const importId = /^scene-[a-f0-9]{16}$/;
export const repeatId = /^wide-(msplat|msplat-fast|instant|quick|enhanced|draft|preview|high|detail)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\d{2}-[A-Za-z0-9]{6}$/;
export const originals = ['High', 'Preview'];
export const sceneId = id => typeof id === 'string' && (importId.test(id) || repeatId.test(id));
export const isSceneId = id => originals.includes(id) || sceneId(id);
