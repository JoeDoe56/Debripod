// Drives real enter (setView push) and back (goBack) for a long and a short list.
const {chromium}=require('playwright');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../..');
const types={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.ttf':'font/ttf','.woff2':'font/woff2','.png':'image/png','.html':'text/html'};
function api(u){
  if(u.pathname==='/api/bootstrap') return {ok:true,asset_version:'probe',device_settings_user_id:'probe',ui_defaults:{visualizer:false}};
  if(u.pathname==='/api/library/config') return {ok:true,roots:[{id:'fixture',name:'Fixture',mode:'metadata'}],aggregate_root:{id:'__all__',name:'Library',mode:'metadata'}};
  if(u.pathname==='/api/setup/status') return {ok:true,complete:true,required:false};
  if(u.pathname==='/api/settings') return {ok:true,settings:{},connections:{},tools:{},device_settings_user_id:'probe'};
  if(u.pathname==='/api/auth/status') return {ok:true,logged_in:false,username:'Fixture'};
  return {ok:true,items:[],tasks:[],now:null,queue:[],history:[],roots:[],settings:{}};
}
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(api(u)));return;}
  const rel=u.pathname==='/'?'debripod/static/shell.html':(u.pathname.startsWith('/static/')?'debripod/static/'+u.pathname.slice(8):u.pathname.slice(1));
  const file=path.join(base,rel);
  if(!file.startsWith(base+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  res.end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const port=server.address().port;
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:430,height:932}});
  const errors=[];page.on('pageerror',e=>errors.push(String(e.message)));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(()=>typeof resetList==='function'&&typeof setView==='function'&&typeof goBack==='function'&&typeof libList!=='undefined'&&!!libList,null,{timeout:30000});
  const run=(n,sel,tag)=>page.evaluate(async({n,sel,tag})=>{
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const mk=(n,t)=>Array.from({length:n},(_,i)=>({kind:'track',media:'audio',root_id:'fixture',rel:`${t}-${i}.flac`,label:`${t} ${i}`,secondary:`${t} ${i} · Artist`,track_number:i+1}));
    const measure=()=>{const L=libList.getBoundingClientRect();const row=libList.querySelector('.ipodItem.sel');
      return row?{inDom:true,y:row.getBoundingClientRect().top-L.top,selIdx:state.sel}:{inDom:false};};
    const view={kind:'metalist',level:'songs',label:tag,root:{id:'__all__'},load:async()=>{resetList(mk(n,tag));}};
    await setView(view,false);
    await wait(300);
    setSelectionFast(sel);
    await wait(400);
    const before=measure();
    const child={kind:'metalist',level:'child',label:'Child',root:{id:'__all__'},load:async()=>{resetList(mk(3,'child'));}};
    await setView(child,true);
    await wait(300);
    await goBack();
    await wait(400);
    const after=measure();
    return {before,after,deltaY:after.inDom&&before.inDom?after.y-before.y:null};
  },{n,sel,tag});
  const lr=await run(2000,1500,'long');
  const sr=await run(20,10,'short');
  console.log(JSON.stringify({long:lr,short:sr,pageErrors:errors.length}));
  const near=d=>d!==null&&Math.abs(d)<=4;
  const longOk=lr.after.inDom&&near(lr.deltaY), shortOk=sr.after.inDom&&near(sr.deltaY);
  console.log('VERDICT long(2000,sel1500):',longOk?'PASS':'FAIL','short(20,sel10):',shortOk?'PASS':'FAIL');
  if(!longOk||!shortOk||errors.length) process.exitCode=1;
  await browser.close();server.close();
})().catch(e=>{console.error('PROBE FAILED',e.message);process.exit(1);});
