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
test('wide layout: T key cycles tabs, wraps, and keeps the P-key guards',()=>{
 const f=load(900);
 assert.equal(f.api.testing.activeTab(),'perf');
 f.key({key:'t',preventDefault(){}});assert.equal(f.api.testing.activeTab(),'backend');
 f.key({key:'T',preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
 f.key({key:'t',ctrlKey:true,preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
 f.key({key:'t',repeat:true,preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
 f.key({key:'t',target:{isContentEditable:true},preventDefault(){}});assert.equal(f.api.testing.activeTab(),'ai');
 for(let i=0;i<6;i++) f.key({key:'t',preventDefault(){}});
 assert.equal(f.api.testing.activeTab(),'perf');
});
test('wide layout has no T button; tall layout shows it next to P only while open',()=>{
 const wide=load(900);
 wide.settings.performanceOverlayText=true; wide.api.refresh();
 assert.equal(wide.elements[1].style.display,'none');
 const tall=load(430);
 tall.key({key:'p',preventDefault(){}});
 assert.equal(tall.elements[1].style.display,'block');
 tall.key({key:'p',preventDefault(){}});
 assert.equal(tall.elements[1].style.display,'none');
});
test('tall layout: the T button cycles tabs and the T key does nothing',()=>{
 const f=load(430);
 f.key({key:'p',preventDefault(){}});
 f.elements[1].click();
 assert.equal(f.api.testing.activeTab(),'backend');
 f.key({key:'t',preventDefault(){}});
 assert.equal(f.api.testing.activeTab(),'backend');
});
