import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../../debripod/static/js/performance-overlay.js',import.meta.url),'utf8');
function load(innerWidth){
 const listeners=new Map(),elements=[];
 const settings={performanceOverlayText:false};
 const node=()=>({style:{},hidden:false,setAttribute(){},appendChild(){},addEventListener(name,fn){this[name]=fn;},getBoundingClientRect:()=>({left:0,top:0,right:34,bottom:34,width:34,height:34})});
 const document={readyState:'complete',body:{appendChild(el){elements.push(el);}},createElement:node,getElementById:()=>null};
 const window={innerWidth,innerHeight:800,addEventListener:(key,fn)=>listeners.set(key,fn),DebriPod:{uiSettings:{settings,saveUiSettings(){}}}};
 vm.runInNewContext(source,{window,document,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
 return {api:window.DebriPod.performanceOverlay,settings,key:listeners.get('keydown'),elements};
}
test('T key cycles tabs while the panel is open, wraps, and keeps the P-key guards',()=>{
 for(const width of [900,430]){
  const f=load(width);
  assert.equal(f.api.testing.activeTab(),'perf');
  // Closed panel: T does nothing.
  f.key({key:'t',preventDefault(){}});assert.equal(f.api.testing.activeTab(),'perf');
  f.key({key:'p',preventDefault(){}});
  f.key({key:'t',preventDefault(){}});assert.equal(f.api.testing.activeTab(),'backend');
  f.key({key:'T',preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
  f.key({key:'t',ctrlKey:true,preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
  f.key({key:'t',repeat:true,preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
  f.key({key:'t',target:{isContentEditable:true},preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
  for(let i=0;i<6;i++) f.key({key:'t',preventDefault(){}});
  assert.equal(f.api.testing.activeTab(),'perf');
 }
});
function showP(f){ const t={timeStamp:0}; f.elements[0].click(t); f.elements[0].click({timeStamp:10}); f.elements[0].click({timeStamp:20}); }
test('T button: never in wide layout; in tall layout only with the P button shown and the panel open',()=>{
 const wide=load(900);
 showP(wide);
 wide.settings.performanceOverlayText=true; wide.api.refresh();
 assert.equal(wide.elements[1].style.display,'none');
 const tall=load(430);
 tall.key({key:'p',preventDefault(){}});
 // P button hidden (not triple-tapped): T button hidden too.
 assert.equal(tall.elements[1].style.display,'none');
 showP(tall);
 assert.equal(tall.elements[1].style.display,'block');
 tall.key({key:'p',preventDefault(){}});
 assert.equal(tall.elements[1].style.display,'none');
});
test('tall layout: the T button and the T key both cycle tabs',()=>{
 const f=load(430);
 f.key({key:'p',preventDefault(){}});
 f.elements[1].click();
 assert.equal(f.api.testing.activeTab(),'backend');
 f.key({key:'t',preventDefault(){}});
 assert.equal(f.api.testing.activeTab(),'ai');
});
