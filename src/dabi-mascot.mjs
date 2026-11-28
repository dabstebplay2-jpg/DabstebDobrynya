const animationUrl='/assets/obsidian/animations.json';
const stateNames=new Set(['idle','thinking','searching','reading','coding','compacting','error','success']);
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let manifest;
const sheets=new Map(), views=new WeakMap();
let active, timer=0;
let settings={visible:true,motion:true,quotes:false};

const observer=new IntersectionObserver(entries=>{
  const entry=entries.find(item=>item.target===active?.node);
  if (!entry) return;
  active.visible=entry.isIntersecting;
  play();
});

function play() {
  clearTimeout(timer);
  if (!active?.visible || !active.data || !settings.motion || reduced.matches || document.hidden) return;
  const view=active;
  timer=setTimeout(()=>{
    const next=view.frame+1;
    if (next<view.data.frameCount || view.data.loop) {
      draw(view,next%view.data.frameCount);
      play();
    } else if (view.data.nextState) {
      observer.unobserve(view.node);
      active=undefined;
      void paint(view,view.data.nextState,true);
    }
  },view.data.frameDurationsMs[view.frame]);
}

function draw(view,frame) {
  const {columns,rows}=view.grid;
  view.frame=frame;
  view.node.style.backgroundPosition=(frame%columns)*100/(columns-1)+'% '+
    Math.floor(frame/columns)*100/(rows-1)+'%';
}

function load(name) {
  manifest ||= fetch(animationUrl).then(response=>{
    if (!response.ok) throw Error('Animation metadata unavailable');
    return response.json();
  });
  if (!sheets.has(name)) sheets.set(name,manifest.then(async grid=>{
    const data=grid.animations[name];
    if (!data || data.sprite!==name+'.png') throw Error('Unknown animation');
    const image=new Image();
    image.src='/assets/obsidian/'+name+'.webp';
    await image.decode();
    return {grid,data,url:image.src};
  }));
  return sheets.get(name);
}

async function paint(view,name,still=false) {
  try {
    const {grid,data,url}=await load(name);
    if ((!still&&view.name!==name) || !view.node.isConnected || view.node.hidden || views.get(view.node)!==view) return;
    view.grid=grid;
    view.data=data;
    view.node.style.backgroundSize=grid.columns*100+'% '+grid.rows*100+'%';
    view.node.style.backgroundImage='url("'+url+'")';
    view.node.dataset.sprite=name;
    draw(view,0);
    if (active===view) play();
  } catch {
    // Work status stays readable when the optional artwork is unavailable.
  }
}

function stop() {
  if (active) observer.unobserve(active.node);
  active=undefined;
  clearTimeout(timer);
}

export function releaseMascot() {
  stop();
}

export function configureMascot(preferences) {
  settings=preferences;
  if (!settings.visible) stop();
  else play();
}

export function showMascot(node,name,animate) {
  if (!stateNames.has(name)) name='idle';
  node.hidden=!settings.visible;
  if (!settings.visible) { views.delete(node); return; }
  let view=views.get(node);
  if (view?.name===name && view.animate===animate) return;
  if (active?.node===node || animate) stop();
  view={node,name,animate,visible:false};
  views.set(node,view);
  if (animate) {
    active=view;
    observer.observe(node);
  }
  void paint(view,name);
}

reduced.addEventListener('change',play);
document.addEventListener('visibilitychange',play);
