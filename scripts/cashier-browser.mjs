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
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents:String.raw`
    import {createRoot} from 'react-dom/client';
    import {ConfirmationHost} from './src/components/ui/ConfirmAction';
    import {CashierWorkspace} from './src/pages/CashierWorkspace';
    let pending=true,paid=false,calls=0,errors=0;
    const actions=[];
    window.print=()=>actions.push('print');

    window.addEventListener('unhandledrejection',()=>errors++);
    window.fetch=async (url,opts)=>{
      if(url.endsWith('/generate')||url.endsWith('/split')||url.endsWith('/discount')){
        const data=JSON.parse(opts.body);
        if(data.tableSessionId==='visit') actions.push('generate');
        if(data.splitCount===2) actions.push('split');
        if(data.discountAmount===0 && data.tipAmount===0) actions.push('discount');
        return Response.json({bill:{id:'fixture'}});
      }
      if(url.endsWith('/pay')){
        calls++;
        const data=JSON.parse(opts.body);
        if(pending || !data.confirmed || data.expectedOutstanding!==1575 || data.method!=='CASH') errors++;
        if(calls===1) return Response.json({error:'Check balance again'},{status:409});
        paid=true;
        return Response.json({payment:{status:'PAID',amount:1575,receipt_number:'R01'}});
      }
      const settlement={paid:paid?1575:0,pending:pending?1575:0,outstanding:paid?0:1575,
        status:pending?'PENDING_ONLINE':paid?'PAID':'UNPAID',hasOnline:pending,canCollect:!pending&&!paid,
        canAdjust:!pending&&!paid,splits:[{part:1,remaining:787.5},{part:2,remaining:787.5}]};
      const bill={id:'fixture',status:paid?'PAID':'UNPAID',bill_number:'B01',table_number:'T03',total_amount:1575,subtotal:1575,
        tip_amount:0,discount_amount:0,gst_amount:0,service_charge:0,split_count:2,settlement};
      return Response.json({restaurant:{name:'Test'},activeSessions:[{table_session_id:'visit',table_number:'T03',orders_total:1575,orders_count:1}],bills:[bill],payments:[],collectionStats:[]});
    };
    const noop=()=>{};
    createRoot(document.querySelector('main')).render(<><ConfirmationHost/><CashierWorkspace user={{role:'CASHIER',name:'Test'}} onNavigateHome={noop} onLogout={noop}/></>);
    const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes(t));
    const pause=()=>new Promise(resolve=>setTimeout(resolve,180));
    (async()=>{
      for(let i=0;i<8&&!document.body.innerText.includes('Previous payment pending');i++) await pause();
      const blocked=!button('Collect Full') && document.body.innerText.includes('Previous payment pending');
      pending=false;
      button('Refresh bills').click();
      await pause();
      const exact=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
      const search=document.querySelector('input[placeholder*="Search bill"]');
      const input=async value=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,value);
        search.dispatchEvent(new Event('input',{bubbles:true}));
        await pause();
      };
      await input('NoMatch');
      if(!document.body.innerText.includes('No matching bills')) errors++;
      await input('T03');
      button('B01').click();
      button('Print').click();
      for(const label of ['Open Bill','Split','Apply']){
        exact(label).click();
        await pause();
      }
      if(actions.join(',')!=='print,generate,split,discount'||!!button('Razorpay')) errors++;
      for(const method of ['UPI','CARD','CASH']){
        exact(method).click();
        await pause();
        if(!button('Collect Full').textContent.includes(method)) errors++;
      }
      const collect=button('Collect Full');
      collect.click();
      await pause();
      exact('Cancel').click();
      await pause();
      const cancel=calls===0 && !!button('Collect share');

      collect.click();collect.click();
      await pause();
      exact('Confirm payment').click();
      await pause();
      const conflict=calls===1 && document.body.innerText.includes('Check balance again');
      button('Collect Full').click();
      await pause();
      exact('Confirm payment').click();
      await pause();
      const success=calls===2 && !button('Collect Full') && document.body.innerText.includes('R01');
      const fits=document.documentElement.scrollWidth<=innerWidth;
      parent.document.title=[blocked&&cancel&&conflict&&success&&!errors&&fits?'PASS':'FAIL',innerWidth,blocked,cancel,conflict,success,errors,fits].join(' ');
    })().catch(e=>parent.document.title='FAIL '+e.message+' '+document.body.innerText.slice(-300).replaceAll('\n',' '));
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
    const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-background-networking','--disable-gpu','--no-first-run','--user-data-dir='+profile,'--window-size='+width+',900','--virtual-time-budget=10000','--dump-dom','http://127.0.0.1:'+server.address().port+(width===390?'/mobile':'/')],{timeout:25000,windowsHide:true});
    const title=stdout.match(/<title>(.*?)<\/title>/)?.[1];
    console.log(title);
    if(!title?.startsWith('PASS')) process.exitCode=1;
  }
} finally { server.close(); }
