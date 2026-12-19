// Run after npm run build with CHROME_PATH set if Chrome is installed elsewhere.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const css = (await readdir('dist/assets')).find(name=>name.startsWith('index-') && name.endsWith('.css'));
if (!css) throw Error('Build the application first');
const styles = await readFile('dist/assets/'+css);
const bundle = await build({
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import {createRoot} from 'react-dom/client';
    import {WaiterWorkspace} from './src/pages/WaiterWorkspace';
    let calls=0, errors=0, available=false;
    window.addEventListener('unhandledrejection',()=>errors++);
    window.fetch=async (url,options)=>{
      let status=200,body;
      if(url.endsWith('/status')){
        calls++;
        if(calls===1){
          status=409;
          body={code:'TABLE_HAS_UNRESOLVED_ITEMS',error:'Finish and serve the active kitchen orders.',details:{activeOrders:1}};
        }else if(calls===2){
          status=409;
          body={error:'Legacy table conflict'};
        }else{ available=true; body={table:{id:'fixture',status:'AVAILABLE'}}; }
      }else body={tables:[{id:'blocked',table_number:'T3',status:'BILL_REQUESTED',releaseReason:'Verify the pending online payment.'},{id:'fixture',visit_id:'test',label:'Sample',capacity:2,table_number:'T1',status:available?'AVAILABLE':'OCCUPIED'}],readyOrders:[],serviceRequests:[]};
      return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
    };
    const noop=()=>{};
    createRoot(document.querySelector('main')).render(<WaiterWorkspace user={{role:'WAITER',name:'Test'}} onNavigateHome={noop} onLogout={noop}/>);
    const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(t));
    const pause=()=>new Promise(resolve=>setTimeout(resolve,100));
    (async()=>{
      await pause();
      button('Floor Tables').click();
      await pause();
      const blocked=document.body.innerText.includes('pending online payment') &&
        [...document.querySelectorAll('button')].filter(b=>b.textContent.includes('Make Available')).length===1;
      const release=button('Make Available');
      release.click();release.click();
      await pause();
      const conflict=calls===1 && document.body.innerText.includes('Finish and serve');
      button('Make Available').click();
      await pause();
      const legacy=calls===2 && document.body.innerText.includes('Table still in use');
      button('Make Available').click();
      await pause();
      const success=blocked && legacy && calls===3 && document.body.innerText.includes('Table is now available.') && !button('Make Available');
      const fits=document.documentElement.scrollWidth<=innerWidth;
      parent.document.title=[conflict&&success&&!errors&&fits?'PASS':'FAIL',innerWidth,conflict,success,errors,fits].join(' ');
    })();
  `}, define:{'import.meta.env.DEV':'false','process.env.NODE_ENV':'"production"'},jsx:'automatic',bundle:true,write:false,minify:true
});
const server=createServer((req,res)=>{
  if(req.url==='/script.js') return res.writeHead(200,{'Content-Type':'application/javascript'}).end(bundle.outputFiles[0].contents);
  if(req.url==='/style.css') return res.writeHead(200,{'Content-Type':'text/css'}).end(styles);
  if(req.url==='/' || req.url==='/mobile') return res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>waiting</title><iframe height="850" width="'+(req.url==='/mobile'?390:1366)+'" src="/fixture"></iframe>');
  if(req.url!=='/fixture') return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'"}).end('<!doctype html><title>waiting</title><link rel="stylesheet" href="/style.css"><main></main><script src="/script.js"></script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
  for(const width of [390,1366]){
    const profile=await mkdtemp(join(tmpdir(),'ed-browser-'));
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-background-networking','--disable-gpu','--no-first-run','--user-data-dir='+profile,'--window-size='+width+',900','--virtual-time-budget=3000','--dump-dom','http://127.0.0.1:'+server.address().port+(width===390?'/mobile':'/')],{timeout:25000,windowsHide:true});
    const title=stdout.match(/<title>(.*?)<\/title>/)?.[1];
    console.log(title);
    if(!title?.startsWith('PASS')) process.exitCode=1;
  }
} finally { server.close(); }
