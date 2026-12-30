const original = {
  farSigma: ['Aperture',0,.025,.0001],
  swirl: ['Swirl',0,3,.01],
  curvature: ['Curvature',-.4,.4,.01],
  falloff: ['Falloff',.5,4,.01],
  saturation: ['Saturation',0,1.5,.01],
  warmth: ['Warmth',-.2,.2,.005],
  shoulder: ['Shoulder',0,1,.01],
  halation: ['Halation',0,.5,.005],
  veil: ['Veil',0,.2,.005],
  cornerLoss: ['Corner loss',0,.8,.01],
  grain: ['Grain',0,.08,.001],
  grainSize: ['Grain size',.5,4,.05]
};
const priorRanges = {
  ...original,
  tilt:['Tilt',-.7,.7,.01], swing:['Swing',-.7,.7,.01], oval:['Oval',1,3,.05],
  toe:['Black lift',0,.15,.005], split:['Split tone',-1,1,.01], ortho:['Blue bias',0,1,.01],
  exposure:['EV',-3,3,.05], flare:['Flare',0,1,.01],
  azimuth:['Azimuth',-180,180,1], elevation:['Elevation',-90,90,1], sunDepth:['Range',0,12,.05],
  leak:['Light leak',0,1,.01], leakAngle:['Leak angle',-180,180,1],
  develop:['Develop',0,1,.01], strokes:['Strokes',0,1,.01],
  fade:['Mist',0,1,.01], dissolve:['Dissolve',0,1,.01]
};
export const ranges = {...priorRanges,fisheye:['Fisheye',0,1,.01]};
export const sunDefaults = {flare:0,azimuth:-22,elevation:20,sunDepth:0};
const enabled = {lens:true,film:true,monochrome:false};
const extra = {tilt:0,swing:0,oval:1,fisheye:0,toe:0,split:0,ortho:0,
  exposure:0,...sunDefaults,leak:0,leakAngle:0,
  develop:0,strokes:0,fade:0,dissolve:0};
const forest = {
  ...enabled,...extra,farSigma:.007,swirl:1.35,curvature:.12,falloff:1.6,
  saturation:.9,warmth:.035,shoulder:.32,halation:.07,veil:.025,cornerLoss:.26,
  grain:.007,grainSize:1
};
const garden = {
  ...enabled,...extra,farSigma:.0055,swirl:.22,curvature:.03,falloff:2,
  saturation:.78,warmth:.05,shoulder:.38,halation:.12,veil:.015,cornerLoss:.2,
  grain:.021,grainSize:1.35
};
// Personal interpretations of the observed backlight and monochrome stock.
const backlight = {...forest,farSigma:.009,swirl:1.68,falloff:1.35,curvature:.14,
  saturation:.83,warmth:.095,shoulder:.55,halation:.105,veil:.04,cornerLoss:.32,
  toe:.045,split:.32,exposure:-.45};
const silver = {...garden,farSigma:.0065,monochrome:true,grain:.029,grainSize:1.1,
  shoulder:.52,cornerLoss:.29,toe:.075,exposure:-.65};

export const groups = {
  lens:['farSigma','swirl','curvature','falloff','tilt','swing','oval','fisheye'],
  film:['saturation','warmth','shoulder','halation','veil','cornerLoss','grain','grainSize','toe','split','ortho']
};
export const lightFields = ['exposure','flare','azimuth','elevation','sunDepth','leak','leakAngle'];
export const splatFields = ['develop','strokes','fade','dissolve'];
const lens = (farSigma,swirl,curvature,falloff,tilt=0,swing=0,oval=1)=>
  ({farSigma,swirl,curvature,falloff,tilt,swing,oval,fisheye:0});
const reference = {'Forest Swirl':forest,'Garden 4×5':garden,'Forest · Backlight':backlight,'Garden · Silver':silver};
const lenses = {
  'Helios':lens(.007,.78,.08,1.9),
  'Petzval':lens(.0105,2.7,.24,1.25),
  'Tilt & swing':lens(.011,0,0,2,.48,-.18),
  'Anamorphic':lens(.009,0,0,2,0,0,2.1),
  'Fisheye':{...lens(.002,0,0,2),fisheye:1},
  'Modern':lens(.006,0,0,2)
};
const films = {
  'Warm pastel':{...forest,saturation:.68,warmth:.12,shoulder:.72,halation:.095,veil:.05,
    cornerLoss:.095,grain:.013,grainSize:1.4,toe:.095,split:.25},
  'Tungsten':{...forest,saturation:.92,warmth:-.14,shoulder:.45,halation:.39,veil:.045,
    cornerLoss:.27,grain:.017,grainSize:1.2,toe:.025,split:.62},
  'Grainy mono':{...garden,monochrome:true,shoulder:.24,halation:.03,veil:.01,
    cornerLoss:.34,grain:.043,grainSize:1.55,toe:.045},
  'Wet plate':{...garden,saturation:.06,warmth:.14,shoulder:.63,halation:.055,veil:.05,
    cornerLoss:.59,grain:.034,grainSize:1.75,toe:.06,split:-.55,ortho:.92},
  'Neutral':{...forest,saturation:1,warmth:0,shoulder:0,halation:0,veil:0,cornerLoss:0,grain:0}
};
export const treatments = {
  lens:{'Forest Swirl':forest,'Garden 4×5':garden,'Forest · Backlight':backlight,'Garden · Silver':silver,...lenses},
  film:{...reference,...films}
};
export function treatment(k,name) {
  const values=treatments[k][name];
  const patch=Object.fromEntries(groups[k].map(key=>[key,values[key]]));
  if (k==='film') patch.monochrome=values.monochrome;
  return patch;
}
function pair(glass,stock) {
  return {...forest,...treatment('lens',glass),...treatment('film',stock)};
}
export const looks = {
  ...reference,
  'Helios · Pastel':pair('Helios','Warm pastel'),
  'Petzval · Mono':pair('Petzval','Grainy mono'),
  'Tilt · Wet plate':pair('Tilt & swing','Wet plate'),
  'Oval · Tungsten':pair('Anamorphic','Tungsten'),
  'Modern · Neutral':pair('Modern','Neutral')
};

export const version=4;
// Validate the full saved format before dropping retired controls.
const legacyEdges={border:['Border',0,.1],cornerRadius:['Radius',0,.12]};
const legacySwitches={...enabled,frame:true};
const schemas=new Map([
  [1,{switches:legacySwitches,fields:{...original,...legacyEdges}}],
  [2,{switches:legacySwitches,fields:{...priorRanges,...legacyEdges,gate:['Gate wear',0,1]}}],
  [3,{switches:enabled,fields:priorRanges}],
  [version,{switches:enabled,fields:ranges}]
]);
export function validPreset(data) {
  const {name,look}=data||{};
  const schema=schemas.get(data?.version);
  if (!schema || typeof name!=='string' || name.trim().length<1 || name.length>64 ||
      !look || Object.keys(data).length!==3 ||
      Object.keys(look).length!==Object.keys(schema.fields).length+Object.keys(schema.switches).length)
    throw Error('Expected a named version 1, 2, 3 or 4 look.');
  const current={...extra};
  for (const k of Object.keys(schema.switches)) {
    if (typeof look[k]!=='boolean') throw Error('Missing switch for '+k);
    if (Object.hasOwn(enabled,k)) current[k]=look[k];
  }
  for (const [k,[label,lo,hi]] of Object.entries(schema.fields)) {
    if (!Number.isFinite(look[k]) || look[k]<lo || look[k]>hi)
      throw Error(label+' must be between '+lo+' and '+hi+'.');
    if (Object.hasOwn(ranges,k)) current[k]=look[k];
  }
  return {version,name:name.trim(),look:current};
}
// Keep the storage namespace so older browser libraries can be upgraded in place.
export function readLocal(key, fallback) {
  try {return JSON.parse(localStorage.getItem('photo.v1.'+key)) ?? fallback;}
  catch {return fallback;}
}
export function writeLocal(key,value) {
  localStorage.setItem('photo.v1.'+key,JSON.stringify(value));
}
