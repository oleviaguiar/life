// Executar: node --test tests/stability.test.cjs
// Sem navegador, rede ou credenciais reais. As operações Supabase são simuladas.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].at(-1)[1];
const cloud = script.slice(script.indexOf('const cloudUrl='), script.indexOf('const sb=document.querySelector'));
const clone = x => JSON.parse(JSON.stringify(x));
const state = (name) => ({tasks:name ? [{id:'task-1',name,date:'2026-12-18'}]:[],projects:[],money:[],lists:[]});
const entry = (name, updated_at='2026-12-18T10:00:00.000Z') => ({data:{state:state(name),theme:'dark'},updated_at});

function harness({remote=null, initial={}, failed=false, confirmation=true, delayWrite=false}={}) {
  const map = new Map(Object.entries(initial));
  let writes=0, downloads=0, offline=failed, release=null, nextDelay=delayWrite;
  const node = () => ({style:{},textContent:'',hidden:false,open:false,setAttribute(){},addEventListener(){},prepend(){},append(){},showModal(){this.open=true},close(){this.open=false},querySelector(){return node()}});
  const memory = {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)};
  const document = {documentElement:{dataset:{theme:'dark'}},createElement:node,querySelector:node,body:node()};
  function query(){
    let operation='read', payload, condition;
    const builder={
      select(){return this},eq(k,v){if(k==='updated_at')condition=v;return this},
      insert(v){operation='insert';payload=v;return this},
      update(v){operation='update';payload=v;return this},
      single(){return this.maybeSingle()},
      async maybeSingle(){
        if(operation==='read')return {data:remote?clone(remote):null,error:null};
        writes++;
        if(nextDelay){nextDelay=false;await new Promise(r=>release=r)}
        if(offline)return {error:{message:'offline'}};
        if(operation==='insert'&&remote)return {error:{code:'23505',message:'duplicate'}};
        if(operation==='update'&&remote?.updated_at!==condition)return {data:null,error:null};
        remote={data:clone(payload.data),updated_at:payload.updated_at};
        return {data:{updated_at:remote.updated_at},error:null};
      }
    };return builder;
  }
  // getSession stays unresolved so that each test explicitly controls startup.
  const client={from:query,auth:{getSession:()=>new Promise(()=>{}),signOut:async()=>({error:null})}};
  const context=vm.createContext({document,window:{supabase:{createClient:()=>client},addEventListener(){}},localStorage:memory,confirm:()=>confirmation,alert(){},render(){},applyTheme(){document.documentElement.dataset.theme=memory.getItem('life-theme')||'dark'},backup(){downloads++},location:{reload(){}}});
  vm.runInContext("let s={tasks:[],projects:[],money:[],lists:[]};const key='life-v1',themeKey='life-theme';"+cloud,context);
  const run=code=>vm.runInContext(code,context);
  return {run,map,start:()=>run("startCloud({id:'test-user'})"),remote:()=>remote,writes:()=>writes,downloads:()=>downloads,setRemote:r=>{remote=r},setOffline:v=>{offline=v},release:()=>release?.(),edit:name=>run("s.tasks=[{id:'task-1',date:'2026-12-18',name:"+JSON.stringify(name)+"}];queueCloud()"),local:()=>JSON.parse(run('JSON.stringify(s)')),status:()=>run('status.textContent'),pending:()=>JSON.parse(memory.getItem('life-cloud-pending-test-user')||'null')};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('carrega a nuvem existente sem gravar',async()=>{
 const h=harness({remote:entry('nuvem')});await h.start();
 assert.equal(h.local().tasks[0].name,'nuvem');assert.equal(h.writes(),0);assert.match(h.status(),/sincronizados/);
});
test('migra dados locais de conta nova sem apagá-los',async()=>{
 const h=harness({initial:{'life-v1':JSON.stringify(state('local'))}});await h.start();
 assert.equal(h.remote().data.state.tasks[0].name,'local');assert.equal(h.writes(),1);
});
test('não migra cache de outra conta',async()=>{
 const h=harness({initial:{'life-v1':JSON.stringify(state('outra conta')),'life-owner':'other-user'}});await h.start();
 assert.equal(h.remote().data.state.tasks.length,0);
});
test('retoma pendência com a mesma versão-base',async()=>{
 const remote=entry('nuvem');
 const initial={'life-cloud-pending-test-user':JSON.stringify({state:state('local'),theme:'dark',baseStamp:remote.updated_at})};
 const h=harness({remote,initial});await h.start();
 assert.equal(h.remote().data.state.tasks[0].name,'local');assert.equal(h.pending(),null);assert.equal(h.writes(),1);
});
test('bloqueia pendência divergente no reinício e exporta antes de usar a nuvem',async()=>{
 const remote=entry('nuvem nova');
 const initial={'life-cloud-pending-test-user':JSON.stringify({state:state('local'),theme:'dark',baseStamp:'2026-12-17T10:00:00.000Z'})};
 const h=harness({remote,initial});await h.start();
 assert.equal(h.writes(),0);assert.match(h.status(),/Conflito/);assert.equal(h.local().tasks[0].name,'local');
 await h.run('resolveConflict()');
 assert.equal(h.downloads(),1);assert.equal(h.local().tasks[0].name,'nuvem nova');assert.equal(h.writes(),0);
 assert.equal(h.pending(),null);
 assert.ok([...h.map.keys()].some(k=>k.startsWith('life-cloud-recovery-test-user-')));
});
test('pendência legada sem versão-base nunca sobrescreve a nuvem',async()=>{
 const initial={'life-cloud-pending-test-user':JSON.stringify({state:state('local velho'),theme:'dark'})};
 const h=harness({remote:entry('nuvem'),initial});await h.start();
 assert.equal(h.writes(),0);assert.match(h.status(),/Conflito/);
});
test('mudança remota durante sessão não sobrescreve a nuvem',async()=>{
 const h=harness({remote:entry('original')});await h.start();h.setRemote(entry('iPad','2026-12-18T11:00:00.000Z'));h.edit('PC');await tick();
 assert.equal(h.remote().data.state.tasks[0].name,'iPad');assert.equal(h.pending().state.tasks[0].name,'PC');assert.match(h.status(),/Conflito/);
});
test('falha de rede guarda pendência e permite nova tentativa',async()=>{
 const h=harness({remote:entry('original'),failed:true});await h.start();h.edit('sem rede');await tick();
 assert.equal(h.pending().state.tasks[0].name,'sem rede');assert.match(h.status(),/Não sincronizado/);
 h.setOffline(false);await h.run('flush()');assert.equal(h.remote().data.state.tasks[0].name,'sem rede');assert.equal(h.pending(),null);
});
test('edição durante envio preserva e envia a versão mais recente',async()=>{
 const h=harness({remote:entry('original'),delayWrite:true});await h.start();
 h.edit('primeira');h.edit('segunda');assert.equal(h.pending().state.tasks[0].name,'segunda');h.release();await tick();await tick();
 assert.equal(h.remote().data.state.tasks[0].name,'segunda');assert.equal(h.writes(),2);assert.equal(h.pending(),null);
});
test('pendência já confirmada na nuvem não é enviada de novo',async()=>{
 const remote=entry('igual');
 const initial={'life-cloud-pending-test-user':JSON.stringify({state:state('igual'),theme:'dark'})};
 const h=harness({remote,initial});await h.start();assert.equal(h.writes(),0);assert.equal(h.pending(),null);
});
test('excluir projeto mantém atividades e remove vínculo inválido',()=>{
 const fn=script.slice(script.indexOf('function del('),script.indexOf('function taskForm('));
 const c=vm.createContext({confirm:()=>true,save(){}});
 vm.runInContext("let s={projects:[{id:'p'}],tasks:[{id:'t',project:'p'}]};let projectFocus='p';"+fn+";del('projects','p')",c);
 assert.equal(vm.runInContext('s.projects.length',c),0);
 assert.equal(vm.runInContext('s.tasks.length',c),1);
 assert.equal(vm.runInContext('s.tasks[0].project',c),'');
 assert.equal(vm.runInContext('projectFocus',c),'');
});
test('ícones conservam onclick, título acessível e conteúdo SVG',()=>{
 const actions=script.slice(script.indexOf('const actionPaths='),script.indexOf('compactActions();new MutationObserver'));
 const make=(text,a,title='')=>({textContent:text,title,innerHTML:text,attrs:{onclick:a},classList:{add(){}},getAttribute(k){return this.attrs[k]},setAttribute(k,v){this.attrs[k]=v}});
 const buttons=[make('Editar','editItem(1)','Editar atividade'),make('×',"del('tasks','id')"),make('Abrir projeto','go(3)'),make('Excluir lista','removeList(1)'),make('⋯','addColumn(1)','Editar ou excluir coluna')];
 const original=buttons.map(b=>b.attrs.onclick);
 const c=vm.createContext({document:{querySelectorAll:()=>buttons}});
 vm.runInContext(actions+';compactActions()',c);
 buttons.forEach((b,i)=>{assert.equal(b.attrs.onclick,original[i]);assert.ok(b.attrs['aria-label']);assert.match(b.innerHTML,/<svg/);});
});

test('texto dos botões tem contraste de pelo menos 4,5:1 para paletas e cores antigas',()=>{
 const fn=script.slice(script.indexOf('function accentContrast('),script.indexOf('function applyAccent('));
 const c=vm.createContext({});
 vm.runInContext(fn,c);
 const luminance=hex=>{
  const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
 };
 const palettes=[...script.match(/const softColors=\[([^\]]+)\]/)[1].matchAll(/#[0-9a-f]{6}/gi),...script.match(/const colors=\[([^\]]+)\]/)[1].matchAll(/#[0-9a-f]{6}/gi)].map(m=>m[0]);
 for(const color of [...palettes,'#007aff','#000000','#ffffff','#777777','#808080']){
  const foreground=vm.runInContext('accentContrast('+JSON.stringify(color)+')',c);
  const a=luminance(color),b=luminance(foreground);
  assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,color+' '+foreground);
 }
});

test('visual mantém menu acessível e ícones de ação com dimensões no toque',()=>{
 assert.match(html,/<nav id="nav" aria-label="Menu principal">/);
 assert.match(script,/aria-current="\$\{i===page\?'page':'false'\}"/);
 assert.match(html,/@media \(pointer: coarse\) \{\s*button\.life-icon \{ width: 36px !important/);
 assert.match(html,/@media \(max-width: 900px\) \{[\s\S]*?nav \{[\s\S]*?overflow-x: auto/);
});

function calendarHarness(){
 const start=script.indexOf('const weekDayNames='),end=script.indexOf('function calendarTabs(',start);
 const time=script.slice(script.indexOf('function timeMinute('),script.indexOf('function timelineClick('));
 const layout=script.slice(script.indexOf('function timelineLayout('),script.indexOf('function timelineEvents('));
 const c=vm.createContext({render(){},today:()=> '2026-12-18',Date});
 vm.runInContext("const date=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');let calendarFocus='2026-12-18',calendarMode='week';"+script.slice(start,end)+time+layout,c);
 return expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
}
test('semana começa na segunda e atravessa mês e ano corretamente',()=>{
 const run=calendarHarness();
 assert.deepEqual(run("calendarDays('week','2027-01-01')"),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03']);
});
test('grade mensal inclui semanas completas e fevereiro bissexto',()=>{
 const run=calendarHarness(),days=run("calendarMonthDays('2028-02-29')");
 assert.equal(days.length%7,0);assert.ok(days.includes('2028-02-29'));assert.equal(days[0],'2028-01-31');
});
test('navegação mensal não pula fevereiro ao sair de dia 31',()=>{
 const run=calendarHarness();
 assert.equal(run("calendarMode='month';calendarFocus='2027-01-31';moveCalendar(1);calendarFocus"),'2027-02-28');
 assert.equal(run("moveCalendar(1);calendarFocus"),'2027-03-28');
});
test('horários em quartos de hora são posicionados em minutos e validados',()=>{
 const run=calendarHarness();
 assert.equal(run("timeMinute('13:15')"),795);
 assert.equal(run("timeString(795)"),'13:15');
 assert.equal(run("timeMinute('24:00')"),null);
 assert.equal(run("timeMinute('')"),null);
});
test('atividades próximas no mesmo dia ficam em colunas diferentes e sem horário fica fora da grade',()=>{
 const run=calendarHarness();
 const g=run("timelineLayout([{id:'a',time:'10:00'},{id:'b',time:'10:15'},{id:'c',time:'11:00'},{id:'all',time:''}])");
 assert.equal(g[0].lanes,2);assert.equal(g[0].entries[0].lane,0);assert.equal(g[0].entries[1].lane,1);assert.equal(g[0].entries[2].lane,0);
 assert.equal(g[0].entries.length,3);
});
