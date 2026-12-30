// Preset IDs are persisted in import.json and used by the local Python worker.
export const training={
  msplat:{engine:'msplat',label:'Balanced',reserveGB:3,
    description:'Up to 100 frames · 1,536 px input · 10,000 steps. More detail than Fast.'},
  'msplat-fast':{engine:'msplat',label:'Fast',reserveGB:3,
    description:'Up to 100 frames · 1,536 px input · 7,000 steps. Shorter training, softer textures.'},
  instant:{engine:'Brush',label:'Instant',reserveGB:1,progressive:true,
    description:'Up to 48 frames · 960 px · 1,000 steps.'},
  draft:{engine:'Brush',label:'Draft',reserveGB:1,
    description:'Up to 48 frames · 960 px · 2,000 steps. Check camera coverage.'},
  quick:{engine:'Brush',label:'Quick',reserveGB:3,progressive:true,
    description:'Up to 100 frames · 1,280 px · 2,000 steps.'},
  enhanced:{engine:'Brush',label:'Enhanced',reserveGB:3,progressive:true,
    description:'Up to 100 frames · 1,536 px · 5,000 steps.'},
  preview:{engine:'Brush',label:'Preview',reserveGB:3,
    description:'Up to 100 frames · 1,536 px · 10,000 steps.'},
  high:{engine:'Brush',label:'High',reserveGB:5,
    description:'Up to 200 frames · 2,048 px · 18,000 steps.'},
  detail:{engine:'Brush',label:'Maximum',reserveGB:10,
    description:'High plus 2,000 refinement steps at up to 3,072 px. Fine export preserves more colour detail.'}
};
export const defaultPreset='preview';
export const isPreset=value=>typeof value==='string' && Object.hasOwn(training,value);
