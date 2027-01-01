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

function harness({remote=null, initial={}, failed=false, confirmation=true, delayWrite=false,networkOffline=false,sessionId=null,readFailed=false}={}) {
  const map = new Map(Object.entries(initial));
  let writes=0, downloads=0, offline=failed, release=null, nextDelay=delayWrite,activeSession=sessionId,networkDown=networkOffline,failReads=readFailed;
  const node = () => {
    const children=new Map();
    return {style:{},textContent:'',hidden:false,open:false,setAttribute(){},removeAttribute(){},addEventListener(){},prepend(){},append(){},showModal(){this.open=true},close(){this.open=false},querySelector(selector){if(!children.has(selector))children.set(selector,node());return children.get(selector)}};
  };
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
        if(operation==='read')return failReads?{error:{message:'Failed to fetch'}}:{data:remote?clone(remote):null,error:null};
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
  const client={from:query,auth:{getSession:()=>activeSession?Promise.resolve({data:{session:{user:{id:activeSession}}},error:null}):activeSession===null?new Promise(()=>{}):Promise.resolve({data:{session:null},error:null}),signOut:async()=>({error:null})}};
  const navigator={get onLine(){return !networkDown}};
  const context=vm.createContext({document,navigator,window:{supabase:{createClient:()=>client},addEventListener(){}},localStorage:memory,confirm:()=>confirmation,alert(){},render(){},applyTheme(){document.documentElement.dataset.theme=memory.getItem('life-theme')||'dark'},backup(){downloads++},location:{reload(){}}});
  vm.runInContext("let s={tasks:[],projects:[],money:[],lists:[]};const key='life-v1',themeKey='life-theme';"+cloud,context);
  const run=code=>vm.runInContext(code,context);
  return {run,map,start:()=>{activeSession='test-user';return run("startCloud({id:'test-user'})")},remote:()=>remote,writes:()=>writes,downloads:()=>downloads,setRemote:r=>{remote=r},setOffline:v=>{offline=v},setNetwork:v=>{networkDown=v},setSession:v=>{activeSession=v},setReadFailed:v=>{failReads=v},release:()=>release?.(),edit:name=>run("s.tasks=[{id:'task-1',date:'2026-12-18',name:"+JSON.stringify(name)+"}];queueCloud()"),local:()=>JSON.parse(run('JSON.stringify(s)')),status:()=>run('status.textContent'),pending:()=>JSON.parse(memory.getItem('life-cloud-pending-test-user')||'null')};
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
 h.setOffline(false);await h.run('lifeReconnect()');assert.equal(h.remote().data.state.tasks[0].name,'sem rede');assert.equal(h.pending(),null);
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

function categoryHarness(){
 const a=script.indexOf('function moneyCategoryKey('),b=script.indexOf('function categoryAction(',a);
 const c=vm.createContext({});
 vm.runInContext("const colors=['#538af0','#50b991','#aa84db','#e5a255'];function validColor(c,f='#007aff'){return /^#[0-9a-f]{6}$/i.test(c||'')?c:f};let s={money:[{id:'1',name:'Mercado',category:'Alimentação',type:'Despesa',date:'2026-11-01',value:350},{id:'2',name:'Almoço',category:' alimentação ',type:'Despesa',date:'2026-12-18',value:150},{id:'3',name:'Jantar',category:'Restaurante',type:'Despesa',date:'2026-12-18',value:80},{id:'4',name:'Reembolso',category:'Restaurante',type:'Receita',date:'2026-10-12',value:25}],categoryNames:{alimentação:'Alimentação',restaurante:'Restaurante',vazia:'Vazia'},categoryColors:{alimentação:'#83b6a4',restaurante:'#d2b08c',vazia:'#b0a0d5'}};"+script.slice(a,b),c);
 return expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
}
test('mesclar categorias preserva tipos, valores, IDs e datas de todos os meses',()=>{
 const run=categoryHarness(),before=run('s.money');
 assert.equal(run("transferMoneyCategory(s,'restaurante','Alimentação','#111111','merge')").count,2);
 const after=run('s.money');
 assert.deepEqual(after.map(({category,...x})=>x),before.map(({category,...x})=>x));
 assert.ok(after.slice(-2).every(x=>x.category==='Alimentação'));
 assert.equal(run("moneyCategories().find(c=>c.key==='alimentação').count"),4);
 assert.equal(run("moneyCategories().some(c=>c.key==='restaurante')"),false);
 assert.equal(run("Object.hasOwn(s.categoryColors,'restaurante')"),false);
 assert.equal(run("s.categoryColors['alimentação']"),'#83b6a4');
});
test('mesclar para categoria nova usa nome e cor escolhidos, preservando as demais',()=>{
 const run=categoryHarness();
 assert.equal(run("transferMoneyCategory(s,'alimentação','  Refeições  ','#d39b9b','merge')").count,2);
 assert.equal(run("s.categoryColors['refeições']"),'#d39b9b');
 assert.equal(run("s.categoryNames['refeições']"),'Refeições');
 assert.deepEqual(run('s.money.map(x=>x.category)'),['Refeições','Refeições','Restaurante','Restaurante']);
 assert.equal(run("moneyCategories().some(c=>c.key==='alimentação')"),false);
});
test('editar nome e cor atualiza variações antigas e mantém contagem',()=>{
 const run=categoryHarness();
 assert.equal(run("transferMoneyCategory(s,'alimentação','Alimentação da casa','#aa84db','rename')").count,2);
 assert.equal(run("s.categoryColors['alimentação da casa']"),'#aa84db');
 assert.deepEqual(run("s.money.slice(0,2).map(x=>x.category)"),['Alimentação da casa','Alimentação da casa']);
});
test('renomear para categoria existente não mescla sem ação explícita',()=>{
 const run=categoryHarness(),before=run('s');
 assert.ok(run("transferMoneyCategory(s,'alimentação',' RESTAURANTE ','#aa84db','rename')").error);
 assert.deepEqual(run('s'),before);
 assert.ok(run("transferMoneyCategory(s,'alimentação',' ALIMENTAÇÃO ','#aa84db','merge')").error);
 assert.deepEqual(run('s'),before);
});
test('excluir categoria vazia remove o cadastro e impede exclusão com lançamentos',()=>{
 const run=categoryHarness(),before=run('s.money');
 assert.ok(run("deleteEmptyMoneyCategory(s,'restaurante')").error);
 assert.equal(run("deleteEmptyMoneyCategory(s,'vazia')").count,0);
 assert.equal(run("moneyCategories().some(c=>c.key==='vazia')"),false);
 assert.deepEqual(run('s.money'),before);
});
test('categorias com cor automática mantêm a cor após outra ser mesclada',()=>{
 const run=categoryHarness();
 run("s.categoryColors={}; moneyCategories()");
 const original=run("categoryColorFor(s,'restaurante')");
 run("transferMoneyCategory(s,'alimentação','Refeições','#aa84db','merge')");
 assert.equal(run("categoryColorFor(s,'restaurante')"),original);
});
test('calendário oferece apenas Mês, Semana e Dia, sem Agenda',()=>{
 const tabs=script.slice(script.indexOf('function calendarTabs('),script.indexOf('function openCalendarTask('));
 assert.match(tabs,/\['month','Mês'\]/);assert.match(tabs,/\['week','Semana'\]/);assert.match(tabs,/\['day','Dia'\]/);
 assert.doesNotMatch(tabs,/Agenda/);assert.doesNotMatch(script,/function calendarAgenda\(/);
});

function overviewHarness(){
 const a=script.indexOf('function overviewWeekGroups('),b=script.indexOf('function dashboardDateLabel(',a);
 const c=vm.createContext({});
 vm.runInContext(script.slice(a,b),c);
 return (items,days,current,selected='')=>JSON.parse(JSON.stringify(vm.runInContext('overviewWeekGroups('+JSON.stringify(items)+','+JSON.stringify(days)+','+JSON.stringify(current)+','+JSON.stringify(selected)+')',c)));
}
const testWeek=['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'];
test('visão geral limita próximas atividades à semana exibida, sem repetir hoje ou incluir etapas sem data',()=>{
 const items=[{id:'today',date:'2026-12-18'},{id:'later',date:'2026-12-19',time:'16:00'},{id:'earlier',date:'2026-12-19',time:'09:15'},{id:'nextWeek',date:'2026-12-21'},{id:'past',date:'2026-12-17'},{id:'done',date:'2026-12-20',done:true},{id:'undated',date:''},{id:'sun',date:'2026-12-20'}];
 const groups=overviewHarness()(items,testWeek,'2026-12-18');
 assert.deepEqual(groups.map(g=>g.date),['2026-12-19','2026-12-20']);
 assert.deepEqual(groups.flatMap(g=>g.items.map(t=>t.id)),['earlier','later','sun']);
});
test('clicar num dia mostra somente a data escolhida e suas atividades concluídas',()=>{
 const items=[{id:'prev',date:'2026-12-17'},{id:'done',date:'2026-12-18',done:true,time:'08:00'},{id:'p',date:'2026-12-18',time:'12:00'},{id:'tomorrow',date:'2026-12-19'}];
 const groups=overviewHarness()(items,testWeek,'2026-12-18','2026-12-18');
 assert.deepEqual(groups.map(g=>g.date),['2026-12-18']);
 assert.deepEqual(groups[0].items.map(x=>x.id),['done','p']);
});
test('projetos preservam progresso calculado com todas as etapas e ações essenciais',()=>{
 const a=script.indexOf('function projectStats('),b=script.indexOf('let projectStatusFilter=',a);
 const c=vm.createContext({});
 vm.runInContext("let s={tasks:[{project:'p',done:true},{project:'p',done:false},{project:'p',done:true},{project:'q',done:true}]};function pct(a){return a.length?Math.round(a.filter(x=>x.done).length/a.length*100):0}"+script.slice(a,b),c);
 assert.equal(vm.runInContext("projectStats('p').progress",c),67);
 assert.equal(vm.runInContext("projectStats('p').steps.length",c),3);
 assert.equal(vm.runInContext("projectStats('empty').progress",c),0);
 const cards=script.slice(script.indexOf('function projects('),script.indexOf('function finance(',script.indexOf('function projects(')));
 assert.match(cards,/Editar projeto/);assert.match(cards,/Excluir projeto/);assert.match(cards,/Abrir projeto/);
 const detail=script.slice(script.indexOf('function projectDetails('),script.indexOf('function addProjectStep('));
 assert.match(detail,/tasks\(steps,/);assert.match(detail,/saveProjectNote/);
});

function projectIconHarness(){
 const a=script.indexOf('const projectGlyphs='),b=script.indexOf('function projectIconButton(',a);
 const c=vm.createContext({});
 vm.runInContext("let projectFocus='',renders=0;function render(){renders++}function projectColor(p){return '#538af0'}function esc(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;')}"+script.slice(a,b),c);
 return expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
}
test('ícones de projeto são opcionais, seguros e compatíveis com projetos antigos',()=>{
 const run=projectIconHarness();
 assert.equal(run("projectGlyphKey(undefined)"),'folder');
 assert.equal(run("projectGlyphKey('music')"),'music');
 assert.equal(run("projectGlyphKey('__proto__')"),'folder');
 assert.equal(run("projectGlyphKey('<img src=x onerror=alert(1)>')"),'folder');
 assert.equal(run("projectBadge({icon:'none'})"),'');
 assert.match(run("projectBadge({icon:'music'})"),/project-cover-icon/);
 assert.match(run("projectGlyph('music')"),/<ellipse/);
 assert.match(run("projectIconPicker('music')"),/name="icon" value="music"[^>]*checked/);
});
test('clique em área livre abre projeto; botão, checkbox ou formulário não dispara navegação',()=>{
 const run=projectIconHarness();
 run("openProjectCard({target:{closest:()=>false}},'p'); renders");
 assert.equal(run('projectFocus'),'p');
 assert.equal(run('renders'),1);
 run("openProjectCard({target:{closest:()=>true}},'outro'); renders");
 assert.equal(run('projectFocus'),'p');
 assert.equal(run('renders'),1);
});
test('capa de projeto aparece na galeria, visão geral e detalhes, e seletor em criação e edição',()=>{
 for(const [name,end] of [['projects','finance'],['dashboardProjects','overviewView'],['projectDetails','addProjectStep']]){
  const part=script.slice(script.indexOf('function '+name+'('),script.indexOf('function '+end+'(',script.indexOf('function '+name+'(')));
  assert.match(part,/projectBadge\(p\)/);
 }
 const create=script.slice(script.indexOf('function openProjectCreator('),script.indexOf('function projects('));
 assert.match(create,/projectIconPicker\(\)/);
 const edit=script.slice(script.indexOf('function editItem('),script.indexOf('function ',script.indexOf('function editItem(')+10));
 assert.match(edit,/projectIconPicker\(x.icon\)/);
});
test('legenda financeira mantém barra colorida e remove o ponto redundante',()=>{
 const a=script.indexOf('function spending('),b=script.indexOf('function ',a+10);
 const part=script.slice(a,b);
 assert.match(part,/expense-track/);assert.match(part,/background:\$\{categoryColor\(k\)\}/);
 assert.doesNotMatch(part,/border-radius:50%/);
 assert.match(part,/conic-gradient/);
});

function listsHarness(){
 const start=script.indexOf('function listColumns('),end=script.indexOf('/* LIFE 2.0 — motion',start);
 const c=vm.createContext({document:{querySelector:()=>null,querySelectorAll:()=>[]},confirm:()=>true,console});
 vm.runInContext(`let activeList='l',s={lists:[{id:'l',name:'Biblioteca',columns:[
 {id:'author',name:'Autor',type:'texto'},{id:'status',name:'Status',type:'status',options:'Quero ler,Lendo,Lido'},{id:'rating',name:'Nota',type:'nota'},{id:'check',name:'Favorito',type:'checkbox'}],
 items:[{id:'a',name:'Meditações',done:false,cells:{author:'Marco Aurélio',status:'Lendo',rating:2.5,check:true}},{id:'b',name:'Peregrino',done:true,cells:{author:'Bunyan',status:'Lido',rating:'10'}},{id:'c',name:'Presença',done:false,cells:{author:'Lourenço',status:'Outro',rating:'2.25'}},{id:'d',name:'Sem nota',done:false,cells:{status:'',rating:''}}],metrics:[]}]};
 function allLists(){return s.lists} let saves=[];function save(x=true){saves.push(x)}function uid(){return 'new'}function esc(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')}
 `+script.slice(start,end)+script.slice(script.indexOf("/* Responsive input:"),script.indexOf("/* End responsive input */")),c);
 return expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
}
test('busca em listas ignora acentos e caixa em todas as colunas e preserva os registros',()=>{
 const run=listsHarness();
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'  MEDITACOES ').map(r=>r.id)"),['a']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'aurelio').map(r=>r.id)"),['a']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'presenca').map(r=>r.id)"),['c']);
 assert.equal(run("dbGet('l').items.length"),4);
});
test('filtros por status, checkbox, vazios e busca combinada funcionam',()=>{
 const run=listsHarness();
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',{col:'status',value:'Lido'}).map(r=>r.id)"),['b']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'marco',{col:'status',value:'Lido'}).map(r=>r.id)"),[]);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',{col:'check',value:false}).map(r=>r.id)"),['b','c','d']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',{col:'status',value:''}).map(r=>r.id)"),['d']);
 assert.ok(run("dbFilterChoices(dbGet('l')).find(g=>g.col==='status').options.some(o=>o.value==='Outro')"));
});
test('ordenação numérica usa valores reais e deixa células vazias por último nos dois sentidos',()=>{
 const run=listsHarness();
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',null,{col:'rating',dir:1}).map(r=>r.id)"),['c','a','b','d']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',null,{col:'rating',dir:-1}).map(r=>r.id)"),['b','a','c','d']);
 assert.deepEqual(run("dbGet('l').items.map(r=>r.id)"),['a','b','c','d']);
});
test('ordenação possui três estados e é separada por lista',()=>{
 const run=listsHarness();
 assert.deepEqual(run("dbSetSort('l','rating'); dbSort.l"),{col:'rating',dir:1});
 assert.deepEqual(run("dbSetSort('l','rating'); dbSort.l"),{col:'rating',dir:-1});
 assert.equal(run("dbSetSort('l','rating'); dbSort.l===undefined"),true);
});
test('resumo de status inclui contagens e controles de filtro',()=>{
 const run=listsHarness();
 const markup=run("dbStatusSummary(dbGet('l'))");
 assert.match(markup,/Lendo<\/span><strong>1/);
 assert.match(markup,/Lido<\/span><strong>1/);
 assert.match(markup,/Outro<\/span><strong>1/);
 assert.match(markup,/Sem valor<\/span><strong>1/);
 assert.match(markup,/dbSetQuick/);
});
test('editar célula salva sem reconstruir a página e atualiza informação do registro',()=>{
 const run=listsHarness();
 assert.equal(run("cellEdit('l','a','status','Lido');dbGet('l').items[0].cells.status"),'Lido');
 assert.equal(run("cellEdit('l','a','name','Novo nome');dbGet('l').items[0].name"),'Novo nome');
 assert.deepEqual(run('saves'),[false,false]);
 assert.equal(run("dbVisibleRows(dbGet('l'),'',{col:'status',value:'Lido'}).length"),2);
 assert.match(script,/function save\(shouldRender=true\).*queueCloud\(\);if\(shouldRender\)render\(\)/);
});
test('nova linha sempre fica visível, mesmo após busca, filtro e ordenação',()=>{
 const run=listsHarness();
 assert.equal(run("dbFilter.l='xyz';dbQuick.l={col:'status',value:'Lido'};dbSort.l={col:'rating',dir:-1};dbAddRow('l');dbVisibleRows(dbGet('l')).at(-1).id"),'new');
 assert.deepEqual(run('saves'),[true]);
 assert.equal(run("dbGet('l').items.length"),5);
});
test('interface de listas mantém edição e exclusão de linhas e colunas, busca e cabeçalhos acessíveis',()=>{
 const run=listsHarness(),markup=run("tableList(dbGet('l'))");
 for(const label of ['Buscar na lista','Filtrar registros','Adicionar coluna','Excluir linha','Editar ou excluir coluna Autor','Nova linha','Contador'])assert.ok(markup.includes(label),label);
 assert.match(markup,/aria-sort="none"/);
 assert.match(markup,/oninput="dbSearch/);
 assert.match(markup,/class="db-empty-row" hidden/);
 assert.equal(run("dbAllColumns(dbGet('l'))[0].name"),'Nome');
 assert.equal(run("dbGet('l').nameLabel='Livro';dbAllColumns(dbGet('l'))[0].name"),'Livro');
});

function life20Harness(){
 const a=script.indexOf('/* LIFE 2.0 — motion'),b=script.indexOf('\nrender();',a);
 const c=vm.createContext({document:{addEventListener(){},querySelector(){return null},querySelectorAll(){return []},getElementById(){return null}},console});
 vm.runInContext(`let next=0;
 function uid(){return 'new-'+(++next)}
 function date(d){return [String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
 ${script.slice(script.indexOf('function timeMinute('),script.indexOf('function timelineClick('))}
 function moneyCategoryKey(v){return String(v??'').trim().toLocaleLowerCase('pt-BR')}
 let s={tasks:[{id:'t',name:'Preparar repertório',date:'2026-12-18',time:'09:15',done:true,project:'p',color:'#123456'}],projects:[{id:'p',name:'Música',description:'Revisar arranjos'}],lists:[{id:'l',name:'Biblioteca',items:[{id:'r',name:'Meditações',cells:{author:'Marco Aurélio'}}]}],money:[{id:'a',name:'Almoço',category:'Alimentação',type:'Despesa',value:50,date:'2026-12-18'},{id:'b',name:'Salário',category:'Trabalho',type:'Receita',value:1000,date:'2027-01-01'},{id:'c',name:'Mercado',category:'Alimentação',type:'Despesa',value:150,date:'2027-01-15'}],moneyRules:[{id:'rr',name:'Internet',category:'Casa',value:99.9,type:'Despesa',frequency:'monthly',startDate:'2026-12-31'}]};
 `+script.slice(a,b),c);
 return expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
}
test('busca global encontra tarefas, projetos e registros por palavras e campos, ignorando acentos',()=>{
 const run=life20Harness();
 assert.deepEqual(run("lifeSearchItems(s,'preparar musica').map(x=>x.id)"),['t']);
 assert.deepEqual(run("lifeSearchItems(s,'arranjos').map(x=>x.kind)"),['project']);
 assert.deepEqual(run("lifeSearchItems(s,'aurelio').map(x=>[x.kind,x.listId,x.id])"),[['entry','l','r']]);
 assert.deepEqual(run("lifeSearchItems(s,'   ')"),[]);
});
test('repetições mensais acomodam fevereiro e retornam ao dia original, inclusive em ano bissexto',()=>{
 const run=life20Harness();
 assert.deepEqual(run("lifeRepeatDates('2027-01-31','monthly',3)"),['2027-01-31','2027-02-28','2027-03-31']);
 assert.deepEqual(run("lifeRepeatDates('2028-01-31','monthly',3)"),['2028-01-31','2028-02-29','2028-03-31']);
 assert.deepEqual(run("lifeRepeatDates('2026-12-31','daily',3)"),['2026-12-31','2027-01-01','2027-01-02']);
 assert.deepEqual(run("lifeRepeatDates('2026-12-31','weekly',2)"),['2026-12-31','2027-01-07']);
 assert.deepEqual(run("lifeRepeatDates('2027-02-30','monthly',3)"),[]);
 assert.deepEqual(run("lifeRepeatDates('2027-01-31','monthly',53)"),[]);
});
test('duplicar mantém projeto, horário e cor; novos IDs e conclusão inicial false',()=>{
 const run=life20Harness(),original=run('s.tasks[0]'),copies=run("lifeDuplicateTasks(s,'t','2026-12-19','weekly',2)");
 assert.equal(copies.length,2);assert.equal(new Set(copies.map(x=>x.id)).size,2);
 assert.ok(copies.every(x=>x.id!==original.id&&!x.done&&x.time===original.time&&x.project===original.project&&x.color===original.color));
 assert.deepEqual(run('s.tasks[0]'),original);
 assert.equal(run('s.tasks.length'),3);
 assert.deepEqual(run("lifeDuplicateTasks(s,'t','not-a-date','weekly',2)"),[]);
 assert.equal(run('s.tasks.length'),3);
});
test('reagendamento usa passos de 15 min, preserva horário no mês e permite sem horário',()=>{
 const run=life20Harness();
 assert.equal(run('lifeSnapMinutes(1)'),1425);
 assert.equal(run('lifeSnapMinutes(-1)'),0);
 assert.equal(run('lifeSnapMinutes(735/1440)'),735);
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','time',735/1440)"),{date:'2026-12-19',time:'12:15'});
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','date',0)"),{date:'2026-12-19',time:'09:15'});
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','untimed',0)"),{date:'2026-12-19',time:''});
 assert.equal(run("lifeScheduleMove(s.tasks[0],'2026-02-30','time',0)"),null);
 assert.equal(run('s.tasks[0].date'),'2026-12-18');
});
test('histórico mensal atravessa ano, respeita categorias e não inclui previsões financeiras',()=>{
 const run=life20Harness();
 assert.deepEqual(run("lifeMonthSeries(s,'2027-01',3)"),[{month:'2026-11',inc:0,out:0},{month:'2026-12',inc:0,out:50},{month:'2027-01',inc:1000,out:150}]);
 assert.deepEqual(run("lifeMonthSeries(s,'2027-01',2,'alimentação')"),[{month:'2026-12',inc:0,out:50},{month:'2027-01',inc:0,out:150}]);
 assert.deepEqual(run("lifeMonthSeries(s,'2027-01',2,'casa')"),[{month:'2026-12',inc:0,out:0},{month:'2027-01',inc:0,out:0}]);
});
test('filtros financeiros podem combinar texto, tipo e categoria sem modificar a lista original',()=>{
 const run=life20Harness(),before=run('s.money');
 assert.deepEqual(run("lifeFilterMoney(s.money,{query:'almoco',type:'Despesa',category:'alimentação',order:'largest'}).map(x=>x.id)"),['a']);
 assert.deepEqual(run("lifeFilterMoney(s.money,{type:'Despesa',order:'largest'}).map(x=>x.id)"),['c','a']);
 assert.deepEqual(run("lifeFilterMoney(s.money,{order:'oldest'}).map(x=>x.id)"),['a','b','c']);
 assert.deepEqual(run('s.money'),before);
});
test('lançamentos mais recentes: último registro do mesmo dia primeiro, mantendo datas e dados originais',()=>{
 const run=life20Harness();
 run("s.money=[{id:'first',date:'2026-12-26',type:'Despesa',category:'Casa',value:50},{id:'past',date:'2026-12-25',type:'Despesa',category:'Casa',value:50},{id:'second',date:'2026-12-26',type:'Despesa',category:'Casa',value:50},{id:'income',date:'2026-12-26',type:'Receita',category:'Casa',value:50},{id:'last',date:'2026-12-26',type:'Despesa',category:'Casa',value:50}]");
 const before=run('s.money');
 assert.deepEqual(run("lifeFilterMoney(s.money,{order:'recent'}).map(x=>x.id)"),['last','income','second','first','past']);
 assert.deepEqual(run("lifeFilterMoney(s.money,{order:'recent',type:'Despesa',category:'casa'}).map(x=>x.id)"),['last','second','first','past']);
 assert.deepEqual(run("lifeFilterMoney(s.money,{order:'oldest'}).map(x=>x.id)"),['past','first','second','income','last']);
 assert.deepEqual(run("lifeFilterMoney(s.money,{order:'largest'}).map(x=>x.id)"),['last','income','second','first','past']);
 assert.deepEqual(run('s.money'),before);
});
test('recorrência mensal, semanal, anual, pausa e data final possuem datas corretas',()=>{
 const run=life20Harness();
 assert.deepEqual(run("lifeRuleOccurrences(s.moneyRules[0],'2027-02')"),['2027-02-28']);
 assert.deepEqual(run("lifeRuleOccurrences({...s.moneyRules[0],frequency:'weekly',endDate:'2027-01-21'},'2027-01')"),['2027-01-07','2027-01-14','2027-01-21']);
 assert.deepEqual(run("lifeRuleOccurrences({startDate:'2028-02-29',frequency:'yearly'},'2029-02')"),['2029-02-28']);
 assert.deepEqual(run("lifeRuleOccurrences({...s.moneyRules[0],paused:true},'2027-01')"),[]);
});
test('registro explícito de recorrência aumenta saldo de despesas somente uma vez',()=>{
 const run=life20Harness();
 assert.equal(run("lifePendingRules(s,'2027-01').length"),1);
 const item=run("lifeRegisterRule(s,'rr','2027-01-31')");
 assert.equal(item.value,99.9);assert.equal(item.recurrenceId,'rr');assert.equal(item.occurrenceDate,'2027-01-31');
 assert.equal(run("lifeRegisterRule(s,'rr','2027-01-31')"),null);
 assert.equal(run("lifeRegisterRule(s,'rr','2027-01-30')"),null);
 assert.equal(run("lifeRegisterRule(s,'rr',null)"),null);
 assert.equal(run("lifePendingRules(s,'2027-01').length"),0);
 assert.equal(run('s.money.length'),4);
 assert.equal(run("Math.round(lifeMonthSeries(s,'2027-01',1)[0].out*100)"),24990);
});
test('mesclar categorias também migra recorrências sem alterar seus valores ou frequência',()=>{
 const run=categoryHarness();
 run("s.moneyRules=[{id:'rule',category:'Restaurante',value:80,frequency:'monthly'},{id:'r2',category:'Vazia',value:100}]");
 assert.ok(run("deleteEmptyMoneyCategory(s,'vazia')").error);
 assert.equal(run("transferMoneyCategory(s,'restaurante','Alimentação','#111111','merge').error || false"),false);
 assert.deepEqual(run('s.moneyRules'),[{id:'rule',category:'Alimentação',value:80,frequency:'monthly'},{id:'r2',category:'Vazia',value:100}]);
});
test('movimento reduzido e controles de arraste por toque e teclado permanecem no código',()=>{
 assert.match(html,/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
 assert.match(html,/life-ring-progress/);
 assert.match(html,/--motion-from/);
 assert.match(html,/lifeTouchStart/);
 assert.match(html,/pointercancel/);
 assert.match(html,/e\.altKey.*?==='n'/);
});

test('cor de destaque é fixa e independente de preferências antigas, sem alterar cores dos registros',()=>{
 const start=script.indexOf('function accentContrast('),end=script.indexOf('function palette(',start);
 const style=new Map(),c=vm.createContext({document:{documentElement:{style:{setProperty(k,v){style.set(k,v)}}}},s:{accent:'#ff0000'}});
 vm.runInContext(script.slice(start,end)+'applyAccent()',c);
 assert.equal(style.get('--accent'),'#899dde');assert.equal(style.get('--accent-contrast'),'#111111');
 assert.equal(c.s.accent,'#ff0000');
 assert.doesNotMatch(script,/s\.accent|setAccent\(|data-accent=/);
 assert.doesNotMatch(html,/id="accentPicker"|Cor da interface/);
 assert.match(script,/ring\(pct\(a\),"#899dde"/);
 assert.match(script,/function palette\(/);
 assert.match(script,/taskColor\(t\)/);
});
test('plasma é opcional, decorativo e a preferência é armazenada apenas neste navegador',()=>{
 const start=script.indexOf('function applyPlasma('),end=script.indexOf('const icons=',start);
 const memory=new Map(),button={setAttribute(k,v){this[k]=v}},document={documentElement:{dataset:{}},getElementById(id){return id==='plasmaBtn'?button:null}};
 const c=vm.createContext({document,localStorage:{getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)}});
 vm.runInContext(script.slice(start,end)+'applyPlasma()',c);
 assert.equal(document.documentElement.dataset.plasma,'on');assert.equal(button['aria-pressed'],'true');
 vm.runInContext('togglePlasma()',c);
 assert.equal(document.documentElement.dataset.plasma,'off');assert.equal(button['aria-pressed'],'false');assert.equal(memory.get('life-plasma-enabled'),'off');
 vm.runInContext('applyPlasma()',c);assert.equal(document.documentElement.dataset.plasma,'off');
 vm.runInContext('togglePlasma()',c);assert.equal(document.documentElement.dataset.plasma,'on');
 assert.match(html,/class="life-plasma" aria-hidden="true"/);assert.match(html,/\.life-plasma \{[^}]*pointer-events:none/);
 assert.match(html,/@media\(prefers-reduced-motion:reduce\)\s*\{\s*\.life-plasma i\{animation:none!important/);
});

test('conta autônoma sem dados remotos inicia vazia e não importa cache legado',async()=>{
 const h=harness({initial:{'life-v1':JSON.stringify(state('local sem proprietário'))}});
 await h.run("startCloud({id:'test-user',user_metadata:{life_start_empty:true}})");
 assert.equal(h.local().tasks.length,0);
 assert.equal(h.remote().data.state.tasks.length,0);
 assert.ok([...h.map.keys()].some(k=>k.startsWith('life-cloud-unowned-recovery-')));
 assert.equal(h.map.get('life-owner'),'test-user');
});
test('conta autônoma com linha remota vazia preserva cópia legada sem transferir dados',async()=>{
 const h=harness({remote:entry(''),initial:{'life-v1':JSON.stringify(state('privado'))},confirmation:false});
 await h.run("startCloud({id:'test-user',user_metadata:{life_start_empty:true}})");
 assert.equal(h.local().tasks.length,0);assert.equal(h.writes(),0);
 assert.ok([...h.map.keys()].some(k=>k.startsWith('life-cloud-unowned-recovery-')));
});
test('disponibilidade de cadastro falha fechada e não aceita respostas fora do limite',()=>{
 const h=harness();
 assert.equal(h.run('lifeSignupSlots(8)'),8);
 assert.equal(h.run('lifeSignupSlots(0)'),0);
 for(const v of ['null','-1','11','"8"','undefined','NaN','8.5','{}'])assert.equal(h.run('lifeSignupSlots('+v+')'),null);
 assert.match(cloud,/client\.rpc\('life_signup_capacity'\)/);
 assert.match(cloud,/slots===null\|\|slots===0/);
});
test('cadastro utiliza autenticação Supabase, confirmação e redirecionamento oficial',()=>{
 assert.match(cloud,/client\.auth\.signUp\(/);
 assert.match(cloud,/life_start_empty:true/);
 assert.match(cloud,/emailRedirectTo:'https:\/\/oleviaguiar\.github\.io\/life\/'/);
 assert.match(cloud,/password\.length<8\|\|password!==f\.get\('confirmation'\)/);
 assert.match(cloud,/data\?\.session&&data\?\.user/);
 assert.match(cloud,/document\.documentElement\.dataset\.lifeAuth='locked'/);
 assert.match(cloud,/document\.documentElement\.dataset\.lifeAuth='ready'/);
});
test('migração tem limite atômico, fechamento por padrão, registro vazio e isolamento no banco',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261218_life_account_limit.sql'),'utf8');
 assert.match(sql,/lock table auth\.users in share row exclusive mode/i);
 assert.match(sql,/occupied between 0 and 10/i);
 assert.match(sql,/signup_enabled boolean not null default false/i);
 assert.match(sql,/update life_internal\.account_quota\s+set occupied = occupied \+ 1\s+where singleton and signup_enabled and occupied < 10/i);
 assert.match(sql,/after insert or delete on auth\.users/i);
 assert.match(sql,/insert into public\.life_data\(user_id, data, updated_at\)/i);
 assert.match(sql,/as restrictive for all to authenticated/i);
 assert.match(sql,/with check \(\(select auth\.uid\(\)\)=user_id\)/i);
 assert.match(sql,/revoke all on table public\.life_data from public, anon/i);
});

test('botão de criação permanece visível e permite abrir o formulário enquanto consulta falha ou demora',()=>{
 const h=harness();
 h.run("lifeCapacity=null;lifeSwitchAuthMode('login')");
 assert.equal(h.run("gate.querySelector('#authSwitch').hidden"),false);
 assert.equal(h.run("gate.querySelector('#authSwitch').disabled"),false);
 h.run("lifeSwitchAuthMode('signup')");
 assert.equal(h.run('lifeAuthMode'),'signup');
 assert.equal(h.run("gate.querySelector('#authConfirmLabel').hidden"),false);
 assert.match(h.run("gate.querySelector('#authAvailability').textContent"),/Não foi possível confirmar vagas/);
 h.run('lifeCapacityLoading=true;lifeRenderSignupAvailability()');
 assert.match(h.run("gate.querySelector('#authAvailability').textContent"),/Verificando vagas/);
});
test('limite atingido mantém opção de cadastro visível, porém bloqueada',()=>{
 const h=harness();
 h.run("lifeCapacity=0;lifeSwitchAuthMode('login')");
 assert.equal(h.run("gate.querySelector('#authSwitch').hidden"),false);
 assert.equal(h.run("gate.querySelector('#authSwitch').disabled"),true);
 assert.match(h.run("gate.querySelector('#authAvailability').textContent"),/Limite de 10 contas atingido/);
});

test('intervalos reservam a duração exata, reutilizam a coluna ao terminar e mantêm atividades antigas',()=>{
 const run=calendarHarness();
 const g=run("timelineLayout([{id:'a',time:'09:00',endTime:'11:00'},{id:'b',time:'09:30',endTime:'10:00'},{id:'c',time:'10:00',endTime:'10:15'},{id:'d',time:'11:00',endTime:'11:15'},{id:'e',time:'12:00'}])");
 assert.equal(g[0].lanes,2);
 assert.equal(g[0].entries[0].end-g[0].entries[0].minute,120);
 assert.equal(g[0].entries[1].lane,1);assert.equal(g[0].entries[2].lane,1);
 assert.equal(g[1].entries[0].lane,0);assert.equal(g[1].entries[0].end-g[1].entries[0].minute,15);
 assert.equal(g[2].entries[0].explicitEnd,null);
 assert.equal(g[2].entries[0].end-g[2].entries[0].minute,60);
});
test('término opcional exige início e horário posterior, incluindo meia-noite ao final do mesmo dia',()=>{
 const run=calendarHarness();
 assert.equal(run("validTaskSchedule({time:'',endTime:'12:00'})"),false);
 assert.equal(run("validTaskSchedule({time:'10:00',endTime:'10:00'})"),false);
 assert.equal(run("validTaskSchedule({time:'10:00',endTime:'09:00'})"),false);
 assert.equal(run("validTaskSchedule({time:'23:45',endTime:'24:00'})"),true);
 assert.equal(run("validTaskSchedule({time:'10:00',endTime:''})"),true);
 assert.equal(run("taskTimeLabel({time:'09:00',endTime:'11:00'})"),'09:00 – 11:00');
 assert.equal(run("taskTimeLabel({time:'09:00'})"),'09:00');
 assert.equal(run("taskTimeLabel({time:'09:00',endTime:'08:00'})"),'09:00');
});
test('opções de término têm 15 minutos, não ultrapassam o mesmo dia e respeitam horários antigos',()=>{
 const a=script.indexOf('function scheduleEndChoices('),b=script.indexOf('function scheduleEndOptions(',a);
 const c=vm.createContext({});
 vm.runInContext(script.slice(script.indexOf('function timeMinute('),script.indexOf('function timelineClick('))+script.slice(a,b),c);
 const run=expr=>JSON.parse(JSON.stringify(vm.runInContext(expr,c)));
 assert.deepEqual(run("scheduleEndChoices('23:15','')"),['23:30','23:45','24:00']);
 assert.deepEqual(run("scheduleEndChoices('','')"),[]);
 assert.deepEqual(run("scheduleEndChoices('23:30','23:50')"),['23:45','23:50','24:00']);
});
test('arrastar intervalos preserva duração e respeita a meia-noite; mover ao dia inteiro remove horários',()=>{
 const run=life20Harness();
 run("s.tasks[0].endTime='11:15'");
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','time',735/1440)"),{date:'2026-12-19',time:'12:15',endTime:'14:15'});
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','time',1)"),{date:'2026-12-19',time:'22:00',endTime:'24:00'});
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','date',0)"),{date:'2026-12-19',time:'09:15',endTime:'11:15'});
 assert.deepEqual(run("lifeScheduleMove(s.tasks[0],'2026-12-19','untimed',0)"),{date:'2026-12-19',time:'',endTime:''});
 const copy=run("lifeDuplicateTasks(s,'t','2026-12-19','once',1)")[0];assert.equal(copy.endTime,'11:15');
});
test('renderização usa altura proporcional e título com intervalo, sem mudar o mês compacto',()=>{
 const a=script.indexOf('function timeMinute('),b=script.indexOf('function unscheduledEvents(',a);
 const c=vm.createContext({calendarMode:'week',dayTasks:()=>[{id:'x',name:'Mixagem',time:'09:00',endTime:'11:00',done:false},{id:'y',name:'Intervalo',time:'11:00',endTime:'11:15'}],taskColor:()=> '#889dde',esc:x=>String(x),lifeDragAttributes:()=>'',lifeDragGrip:()=>''});
 vm.runInContext(script.slice(a,b),c);
 const h=vm.runInContext("timelineEvents('2026-12-18')",c);
 assert.match(h,/top:37.5%;height:8.333333333333332%/);
 assert.match(h,/09:00 – 11:00 · Mixagem/);
 assert.match(h,/timeline-tiny/);
 assert.match(script,/scheduleFields\(x.date,x.time,x.endTime(?:,.*?)?\)/);
 assert.match(script,/name="endTime"/);
 assert.match(script,/if\(addTask\(e\)\)modal.close/);
 assert.match(script,/function calendarEvents\(d,a=dayTasks\(d\)\).*?t.time\|\|''/);
});

test('exclusão pelo editor atua só na atividade escolhida, salva e fecha janela após confirmar',()=>{
 const a=script.indexOf('function taskDeleteButton('),b=script.indexOf('function taskForm(',a);
 const editor={open:true,close(){this.open=false}},c=vm.createContext({editor,document:{getElementById:()=>editor},confirm:()=>true});
 vm.runInContext("let writes=0,s={tasks:[{id:'a',time:'09:00',endTime:'11:00',project:'p'},{id:'b',time:'12:00',project:'p'}],projects:[{id:'p'}]};function save(){writes++}"+script.slice(a,b),c);
 assert.equal(vm.runInContext("deleteTaskFromEditor('a')",c),true);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(s.tasks.map(t=>t.id))',c)),['b']);
 assert.equal(vm.runInContext('s.projects.length',c),1);
 assert.equal(vm.runInContext('writes',c),1);assert.equal(editor.open,false);
 assert.equal(vm.runInContext("deleteTaskFromEditor('a')",c),false);
 assert.equal(vm.runInContext('writes',c),1);
});
test('cancelar exclusão mantém atividade, janela e sincronização intactas',()=>{
 const a=script.indexOf('function taskDeleteButton('),b=script.indexOf('function taskForm(',a);
 const editor={open:true,close(){this.open=false}},c=vm.createContext({document:{getElementById:()=>editor},confirm:()=>false});
 vm.runInContext("let writes=0,s={tasks:[{id:'a'}]};function save(){writes++}"+script.slice(a,b),c);
 assert.equal(vm.runInContext("deleteTaskFromEditor('a')",c),false);
 assert.equal(vm.runInContext('s.tasks.length',c),1);
 assert.equal(vm.runInContext('writes',c),0);assert.equal(editor.open,true);
});
test('ícone de lixeira acessível está disponível no editor do calendário e na lista diária',()=>{
 const a=script.indexOf('function taskDeleteButton('),b=script.indexOf('function del(',a);
 const c=vm.createContext({esc:x=>String(x),dbGlyph:()=>'<svg></svg>'});
 vm.runInContext(script.slice(a,b),c);
 const editor=vm.runInContext("taskDeleteButton('a',true)",c),row=vm.runInContext("taskDeleteButton('a')",c);
 assert.match(editor,/type="button"/);assert.match(editor,/aria-label="Excluir atividade"/);assert.match(editor,/onclick="deleteTaskFromEditor\(this.dataset.taskId\)"/);
 assert.match(row,/onclick="del\('tasks',this.dataset.taskId\)"/);
 assert.match(script,/taskDeleteButton\(x.id,true\)/);assert.match(script,/taskDeleteButton\(t.id\)/);
});

function responsiveHarness(){
 const jobs=new Map(),events=new Map();let id=0;
 const document={hidden:false,activeElement:null,documentElement:{dataset:{}},addEventListener:(name,fn)=>events.set(name,fn)};
 const c=vm.createContext({document,setTimeout(fn){jobs.set(++id,fn);return id},clearTimeout(i){jobs.delete(i)}});
 vm.runInContext(script.slice(script.indexOf('/* Responsive input:'),script.indexOf('/* End responsive input */')),c);
 return {run:x=>vm.runInContext(x,c),document,events,jobs,tick(){for(const [i,fn] of [...jobs]){jobs.delete(i);fn()}}};
}
test('plasma pausa durante edição de texto, retoma ao sair e não anima em aba oculta',()=>{
 const h=responsiveHarness(),d=h.document;h.run('lifeInstallQuiet()');
 assert.equal(d.documentElement.dataset.lifeQuiet,'false');
 d.activeElement={tagName:'INPUT',type:'text'};h.events.get('focusin')({target:d.activeElement});
 assert.equal(d.documentElement.dataset.lifeQuiet,'true');
 d.activeElement={tagName:'TEXTAREA'};h.events.get('focusout')({relatedTarget:d.activeElement});
 assert.equal(d.documentElement.dataset.lifeQuiet,'true');
 d.activeElement={tagName:'INPUT',type:'checkbox'};h.events.get('focusout')({relatedTarget:d.activeElement});
 assert.equal(d.documentElement.dataset.lifeQuiet,'false');
 d.hidden=true;h.events.get('visibilitychange')();assert.equal(d.documentElement.dataset.lifeQuiet,'true');
 d.hidden=false;h.events.get('visibilitychange')();assert.equal(d.documentElement.dataset.lifeQuiet,'false');
 d.activeElement={tagName:'INPUT',type:'search'};h.run('lifeUpdateQuiet()');assert.equal(d.documentElement.dataset.lifeQuiet,'true');
 d.activeElement=null;h.events.get('close')();assert.equal(d.documentElement.dataset.lifeQuiet,'false');
 assert.match(html,/html\[data-life-quiet=true\] \.life-plasma i \{animation-play-state:paused\}/);
 assert.doesNotMatch(html,/backdrop-filter\s*:/);
 assert.equal((html.match(/animation-name:plasma-/g)||[]).length,2);
});
test('buscas agrupam digitação rápida em uma atualização e atalho de teclado aplica a última consulta',()=>{
 const h=responsiveHarness();
 h.run("let result=[];lifeScheduleSearch('finder',()=>result.push('m'));lifeScheduleSearch('finder',()=>result.push('me'));lifeScheduleSearch('finder',()=>result.push('med'));lifeScheduleSearch('money',()=>result.push('valor'))");
 assert.equal(h.jobs.size,2);assert.equal(h.run('result.length'),0);
 assert.equal(h.run("lifeFlushSearch('finder')"),true);assert.deepEqual([...h.run('result')],['med']);
 h.tick();assert.deepEqual([...h.run('result')],['med','valor']);
 h.run("lifeScheduleSearch('db:l',()=>result.push('antigo'));lifeCancelSearch('db:l')");h.tick();assert.equal(h.run('result.length'),2);
 assert.match(script,/lifeFlushSearch\('finder'\);finder\.querySelector/);
 assert.match(script,/lifeScheduleSearch\('money',refreshMoneyResults\)/);
 assert.match(script,/lifeScheduleSearch\("db:"\+id,.*dbRefresh\(l,true\)/);
 assert.match(script,/if\(searchOnly\)return;\s*const summary/);
});
test('observador de ícones processa somente elementos HTML recém-adicionados, não a página inteira',()=>{
 const actions=script.slice(script.indexOf('const actionPaths='),script.indexOf('compactActions();new MutationObserver'));
 let globalScans=0,localScans=0;
 const ns='http://www.w3.org/1999/xhtml';
 const button={nodeType:1,namespaceURI:ns,isConnected:true,parentElement:null,textContent:'Editar',title:'Editar projeto',attrs:{onclick:'editItem()'},getAttribute(k){return this.attrs[k]},setAttribute(k,v){this.attrs[k]=v},classList:{add(){}},matches(){return true},querySelectorAll(){localScans++;return []}};
 const root={nodeType:1,namespaceURI:ns,isConnected:true,parentElement:null,matches(){return false},querySelectorAll(){localScans++;return [button]}};
 button.parentElement=root;
 const c=vm.createContext({document:{querySelectorAll(){globalScans++;return []}},root,button});
 vm.runInContext(actions+";compactAddedActions([{target:root,addedNodes:[root,button,{nodeType:3},{nodeType:1,namespaceURI:'http://www.w3.org/2000/svg',isConnected:true}],removedNodes:[]}])",c);
 assert.equal(globalScans,0);assert.equal(localScans,1);
 assert.match(button.innerHTML,/<svg/);assert.equal(button.attrs.onclick,'editItem()');
 assert.match(script,/new MutationObserver\(compactAddedActions\)/);
});

function mobileHarness(){
 const start=script.indexOf('/* LIFE 3.0 — responsive navigation'),end=script.indexOf("\nif(lifeIsPhone())calendarMode='month'",start);
 const calls=[],nodes=new Map(),form={elements:{name:{focus(){calls.push('focus')}}}};
 const node=id=>({id,dataset:{},open:false,innerHTML:'',title:'',attrs:{},setAttribute(k,v){this.attrs[k]=v},showModal(){this.open=true},close(){this.open=false},querySelector(sel){return sel==='form'?form:null}});
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node(id));return nodes.get(id)},querySelector(){return null},querySelectorAll(){return []}};
 const window={scrollTo(){calls.push('scroll')}};
 const c=vm.createContext({document,window,calls,form,matchMedia:()=>({matches:true}),requestAnimationFrame:fn=>fn()});
 vm.runInContext(`let page=0,projectFocus='',activeList=null,reminderFilter='pending',calendarFocus='2026-12-19',calendarMode='month',s={tasks:[{id:'a',name:'Tarefa <teste>'}],money:[]};
 const weekDayNames=['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'];const esc=x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
 const taskColor=t=>t.color||'#899dde',lifeGlyph=()=>'<svg></svg>';
 function go(n){page=n;calls.push('go:'+n)}
 function render(){calls.push('render')}
 function tasks(items){return items.map(t=>'<p>'+esc(t.name)+'</p>').join('')}
 function dayTasks(d){return [{id:d,name:'Tarefa do dia '+d}]}
 function categoryField(){return '<select name="category"></select>'}
 function moneyColorField(){return '<input name="color">'}
 function lifeMoneyDateDefault(){return '2026-12-19'}
 function updateMoneyColor(){calls.push('color')}
 let validMoney=true;function storeMoney(){calls.push('storeMoney');return validMoney}
 function save(){calls.push('save')}
 function lifeQuickActivity(){calls.push('activity')}
 function openProjectCreator(){calls.push('project')}
 function dbGet(id){return id==='l'?{}:null}
 function dbAddRow(id){calls.push('row:'+id)}
 function editList(){calls.push('list')}
 function editItem(k,id){calls.push('edit:'+id)}
 let deleteConfirmed=false;function del(k,id){calls.push('del:'+id);return deleteConfirmed}
 `+script.slice(start,end),c);
 return {run:expr=>vm.runInContext(expr,c),calls,nodes,document,form};
}
test('mobile mantém cinco destinos, destaca Início em Hoje e conserva Listas em Mais',()=>{
 const h=mobileHarness(),m=h.run('lifeMobileNavMarkup(1)');
 assert.equal((m.match(/<button /g)||[]).length,5);
 assert.match(m,/class="active" aria-current="page" onclick="lifeMobileGo\(0\)"/);
 assert.match(m,/lifeOpenMobileMore\(\)/);
 h.run('lifeMobileGo(1,true)');assert.equal(h.run('page'),1);assert.equal(h.run('reminderFilter'),'today');
 h.run('lifeOpenMobileMore()');assert.match(h.nodes.get('lifeMobileMore').innerHTML,/Listas/);
 h.run('lifeMobileGo(5)');assert.equal(h.run('page'),5);assert.equal(h.nodes.get('lifeMobileMore').open,false);
 assert.match(html,/html\[data-life-auth=locked\] \.life-mobile-nav,html\[data-life-auth=locked\] \.life-mobile-fab\{display:none!important\}/);
});
test('ação rápida é contextual: atividade, projeto, lançamento, lista ou linha',()=>{
 const h=mobileHarness();
 h.run('page=0;lifeMobileQuick();page=3;lifeMobileQuick();projectFocus="p";lifeMobileQuick();page=5;lifeMobileQuick();activeList="l";lifeMobileQuick()');
 assert.deepEqual(h.calls,['activity','project','activity','list','row:l']);
 assert.equal(h.run('lifeMobileQuickLabel(4)'), 'Registrar lançamento');
 assert.equal(h.run('lifeMobileQuickLabel(3,true)'), 'Nova atividade');
 h.run('page=4;lifeMobileQuick()');assert.equal(h.nodes.get('editor').open,true);
 assert.match(h.nodes.get('editor').innerHTML,/Novo lançamento/);assert.match(h.nodes.get('editor').innerHTML,/name="value"[^>]*inputmode="decimal"/);
 h.run('validMoney=false');h.form.onsubmit({preventDefault(){}});
 assert.equal(h.nodes.get('editor').open,true);assert.equal(h.calls.includes('save'),false);
 h.run('validMoney=true');h.form.onsubmit({preventDefault(){}});
 assert.equal(h.nodes.get('editor').open,false);assert.equal(h.calls.at(-1),'save');
});
test('mês compacto limita marcadores, informa contagem, mantém a data e lista as atividades escolhidas',()=>{
 const h=mobileHarness();
 const markup=h.run("lifeMobileMonthButton('2026-12-19',19,[{color:'#123456'},{color:'#abcdef'},{color:'#ccc'},{color:'#ddd'},{color:'#eee'}],true)");
 assert.match(markup,/5 atividades/);assert.match(markup,/aria-pressed="true"/);
 assert.equal((markup.match(/--day-dot:/g)||[]).length,3);
 assert.match(markup,/life-mobile-more-dot/);assert.match(markup,/lifeSelectMonthDay\('2026-12-19'\)/);
 h.run("lifeSelectMonthDay('2026-12-20')");
 assert.equal(h.run('calendarFocus'),'2026-12-20');assert.equal(h.calls.at(-1),'render');
 assert.match(h.run('lifeMobileMonthDetails()'),/Tarefa do dia 2026-12-20/);
 assert.match(h.run('lifeMobileMonthDetails()'),/openCalendarTask\('2026-12-20'\)/);
 assert.match(script,/calendarMonth\(\)\+lifeMobileMonthDetails\(\)/);
 assert.match(html,/\.calendar-month>\.month-cell>\.date-number,\.calendar-month>\.month-cell>\.compact-event,\.calendar-month>\.month-cell>\.more-events\{display:none\}/);
});
test('seleção de semana tem sete dias e mantém acesso aos eventos com duração',()=>{
 const h=mobileHarness(),markup=h.run("lifeMobileWeekStrip(['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'])");
 assert.equal((markup.match(/data-week-day=/g)||[]).length,7);
 assert.match(markup,/data-week-day="2026-12-19" aria-pressed="true"/);
 assert.match(script,/data-timeline-day="\$\{d\}"/);assert.match(script,/timeline\.scrollTo\(\{left:Math\.max\(0,left\),behavior:'smooth'\}\)/);
});
test('gestos horizontais abrem ações, mas não apagam automaticamente nem confundem rolagem',()=>{
 const h=mobileHarness();
 assert.equal(h.run('lifeMobileSwipeDirection(-90,5)'),'left');
 assert.equal(h.run('lifeMobileSwipeDirection(90,5)'),'right');
 assert.equal(h.run('lifeMobileSwipeDirection(20,90)'),null);
 assert.equal(h.run('lifeMobileSwipeDirection(-40,2)'),null);
 h.run("lifeMobileTaskActions('a')");assert.equal(h.nodes.get('lifeMobileActions').open,true);assert.match(h.nodes.get('lifeMobileActions').innerHTML,/Tarefa &lt;teste&gt;/);
 assert.equal(h.calls.length,0);
 h.run("lifeMobileTaskChoice('delete')");assert.equal(h.nodes.get('lifeMobileActions').open,true);
 h.run("deleteConfirmed=true;lifeMobileTaskChoice('delete')");assert.equal(h.nodes.get('lifeMobileActions').open,false);
 h.run("lifeMobileTaskActions('a');lifeMobileTaskChoice('edit')");assert.equal(h.calls.at(-1),'edit:a');
});
test('regras de tela preservam desktop e habilitam iPad, safe areas, teclado, coluna fixa e painel inferior',()=>{
 assert.match(html,/viewport-fit=cover/);assert.match(html,/apple-mobile-web-app-capable" content="yes"/);
 assert.match(html,/\.life-phone-only,\.life-mobile-nav,\.life-mobile-fab,\.life-mobile-month-button,\.life-mobile-month-details,\.life-mobile-week-strip\{display:none\}/);
 assert.match(html,/@media \(min-width:601px\) and \(max-width:1366px\) and \(min-height:481px\) and \(pointer:coarse\)/);
 assert.match(html,/@media \(max-width:600px\), \(max-width:960px\) and \(max-height:480px\) and \(pointer:coarse\)/);
 assert.match(html,/env\(safe-area-inset-bottom\)/);
 assert.match(html,/\.db-table th\.db-type-name,\.db-table td\.db-type-name\{position:sticky;left:40px/);
 assert.match(html,/dialog\[open\]:not\(\.life-auth-gate\)\{position:fixed;inset:auto 0 var\(--life-visual-bottom\) 0/);
 assert.match(html,/html\[data-life-keyboard=true\] \.life-mobile-nav,html\[data-life-keyboard=true\] \.life-mobile-fab\{display:none\}/);
 assert.match(html,/\.life-finance-transactions \.life-money-form\{display:none\}/);
 assert.match(html,/\.project-card-steps\{display:none\}/);
});

test('biblioteca de modelos contém as seis escolhas aprovadas e nenhum dado pré-preenchido',()=>{
 const src=script.slice(script.indexOf('/* LIFE — curated list templates'),script.indexOf('function editList(',script.indexOf('/* LIFE — curated list templates')));
 const c=vm.createContext({esc:v=>String(v)});
 vm.runInContext('let i=0;function uid(){return "f"+(++i)};'+src,c);
 const get=x=>JSON.parse(JSON.stringify(vm.runInContext(x,c)));
 assert.deepEqual(get('Object.keys(dbTemplates)'),['Biblioteca','Estudos bíblicos','Produção musical','Conteúdo','Compras','Lista em branco']);
 const music=get("dbTemplateSchema('Produção musical')");
 assert.equal(music.nameLabel,'Música');
 assert.deepEqual(music.columns.map(c=>[c.name,c.type]),[['Artista','texto'],['Álbum','texto'],['BPM','número'],['Tom','texto'],['Etapa','status'],['Prazo','data'],['Observações','longo']]);
 assert.match(music.columns.find(c=>c.name==='Etapa').options,/Mixagem,Masterização/);
 assert.equal(music.metrics.length,1);assert.equal(music.metrics[0].op,'count');
 const books=get("dbTemplateSchema('Biblioteca')");
 assert.equal(books.nameLabel,'Livro');assert.equal(books.metrics.find(m=>m.op==='avg').col,books.columns.find(c=>c.name==='Nota').id);
 assert.deepEqual(get("dbTemplateSchema('Lista em branco').columns"),[]);
 assert.match(get('dbTemplateCards()'),/Produção musical/);assert.doesNotMatch(get('dbTemplateCards()'),/Pessoas|Clientes/);
 assert.equal((get('dbTemplateCards()').match(/class="db-template-card"/g)||[]).length,6);
 assert.notEqual(get("dbTemplateSchema('Biblioteca').columns[0].id"),get("dbTemplateSchema('Biblioteca').columns[0].id"));
 assert.match(script,/const x=\{\.\.\.a,\.\.\.dbTemplateSchema\(key\),id:uid\(\),items:\[\]\}/);
});
test('filtros simultâneos por coluna preservam dados e combinam busca, status e números',()=>{
 const run=listsHarness();
 assert.deepEqual(run("dbAdvanced.l=[{col:'author',op:'eq',value:'MARCO AURÉLIO'},{col:'rating',op:'min',value:2},{col:'rating',op:'max',value:3}];dbVisibleRows(dbGet('l')).map(r=>r.id)"),['a']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'medita',{col:'status',value:'Lendo'}).map(r=>r.id)"),['a']);
 assert.deepEqual(run("dbVisibleRows(dbGet('l'),'',{col:'status',value:'Lido'}).map(r=>r.id)"),[]);
 assert.equal(run("dbGet('l').items.length"),4);
 assert.match(run("dbAdvancedButton(dbGet('l'))"),/3 ativos/);
 assert.match(run("dbAdvancedFields(dbGet('l'))"),/data-db-col="rating" data-db-op="min"/);
 assert.match(run("dbAdvancedFields(dbGet('l'))"),/Marco Aurélio/);
 assert.deepEqual(run("dbForgetAdvanced('l','rating');dbAdvanced.l.map(f=>f.col)"),['author']);
 assert.equal(run("dbReset('l');Boolean(dbAdvanced.l)"),false);
});
test('intervalo de BPM e prazo, texto longo e filtro por tom exacto',()=>{
 const run=listsHarness();
 assert.deepEqual(run(`s.lists.push({id:'m',nameLabel:'Música',name:'Produção',columns:[{id:'artist',name:'Artista',type:'texto'},{id:'album',name:'Álbum',type:'texto'},{id:'bpm',name:'BPM',type:'número'},{id:'key',name:'Tom',type:'texto'},{id:'deadline',name:'Prazo',type:'data'},{id:'notes',name:'Observações',type:'longo'}],items:[{id:'one',name:'Faixa 1',cells:{artist:'A',album:'X',bpm:'115',key:'C',deadline:'2027-01-15',notes:'Revisar mixagem'}},{id:'two',name:'Faixa 2',cells:{artist:'A',album:'Y',bpm:'125',key:'Cm',deadline:'2027-01-20'}},{id:'three',name:'Faixa 3',cells:{artist:'B',album:'X',bpm:'',key:'C',deadline:'2027-01-15'}}]});
 dbAdvanced.m=[{col:'artist',op:'eq',value:'A'},{col:'album',op:'eq',value:'X'},{col:'key',op:'eq',value:'C'},{col:'bpm',op:'min',value:110},{col:'bpm',op:'max',value:120},{col:'deadline',op:'min',value:'2027-01-01'},{col:'deadline',op:'max',value:'2027-01-31'},{col:'notes',op:'contains',value:'MIXAGEM'}];dbVisibleRows(dbGet('m')).map(r=>r.id)`),['one']);
 assert.deepEqual(run("dbAdvanced.m=[{col:'key',op:'eq',value:'C'}];dbVisibleRows(dbGet('m')).map(r=>r.id)"),['one','three']);
 assert.deepEqual(run("dbAdvanced.m=[{col:'bpm',op:'min',value:0}];dbVisibleRows(dbGet('m')).map(r=>r.id)"),['one','two']);
 assert.match(run("dbAdvancedFields(dbGet('m'))"),/data-db-col="deadline" data-db-op="max"/);
 assert.match(run("dbAdvancedFields(dbGet('m'))"),/data-db-col="notes" data-db-op="contains"/);
 assert.equal(run("dbAdvancedError([{col:'bpm',op:'min',value:120},{col:'bpm',op:'max',value:90}])").includes('limite'),true);
});
test('leitura de filtros interpreta tipos, vazios e rejeita valores inválidos',()=>{
 const run=listsHarness();
 assert.deepEqual(run(`dbReadAdvanced(dbGet('l'),[
 {dataset:{dbCol:'status',dbOp:'eq'},value:'"Lido"'},
 {dataset:{dbCol:'check',dbOp:'eq'},value:'false'},
 {dataset:{dbCol:'rating',dbOp:'min'},value:'0'},
 {dataset:{dbCol:'rating',dbOp:'max'},value:'abc'},
 {dataset:{dbCol:'unknown',dbOp:'eq'},value:'"X"'},
 {dataset:{dbCol:'author',dbOp:'eq'},value:'""'}
 ])`),[{col:'status',op:'eq',value:'Lido'},{col:'check',op:'eq',value:false},{col:'rating',op:'min',value:0},{col:'author',op:'eq',value:''}]);
});

function boardHarness(){
 const a=script.indexOf('const lifeDefaultStages='),b=script.indexOf('let projectStatusFilter=',a);
 const c=vm.createContext({});
 vm.runInContext(script.slice(a,b),c);
 return code=>JSON.parse(JSON.stringify(vm.runInContext(code,c)));
}
test('kanban: projetos antigos recebem colunas virtuais e atividades não são duplicadas',()=>{
 const run=boardHarness();
 assert.deepEqual(run("lifeBoardColumns({}).map(c=>c.id)"),['todo','doing','done']);
 assert.equal(run("lifeTaskLane({}, {done:true,kanbanColumn:'doing'})"),'done');
 assert.equal(run("lifeTaskLane({}, {done:false,kanbanColumn:'unknown'})"),'todo');
 assert.equal(run("lifeTaskLane({}, {done:false,kanbanColumn:'doing'})"),'doing');
});
test('kanban: mover etapa altera o mesmo objeto e conclusão; preserva data, prazo e histórico de coluna',()=>{
 const run=boardHarness();
 const result=run(`let state={projects:[{id:'p'}],tasks:[{id:'t',project:'p',date:'2026-12-20',time:'10:00',endTime:'11:00',done:false}]};
 lifeMoveTaskColumn(state,'p','t','doing');lifeMoveTaskColumn(state,'p','t','done');state`);
 assert.deepEqual(result.tasks,[{id:'t',project:'p',date:'2026-12-20',time:'10:00',endTime:'11:00',done:true,kanbanColumn:'doing'}]);
 assert.equal(run("state.tasks[0].done=false;lifeTaskLane(state.projects[0],state.tasks[0])"),'doing');
 assert.equal(run("lifeMoveTaskColumn(state,'wrong','t','done')"),false);
 assert.equal(run("lifeMoveTaskColumn(state,'p','t','unknown')"),false);
});
test('kanban: excluir coluna move etapas pendentes sem apagar nenhuma ou desmarcar concluídas',()=>{
 const run=boardHarness();
 const result=run(`let state={projects:[{id:'p',kanbanColumns:[{id:'todo',name:'Planejar'},{id:'custom',name:'Revisar'},{id:'done',name:'Feito'}]}],tasks:[{id:'t',project:'p',kanbanColumn:'custom',done:false},{id:'u',project:'p',kanbanColumn:'custom',done:true},{id:'v',project:'other',kanbanColumn:'custom'}]};
 lifeDeleteColumn(state,'p','custom');state`);
 assert.equal(result.tasks.length,3);assert.equal(result.tasks[0].kanbanColumn,'todo');assert.equal(result.tasks[1].done,true);assert.equal(result.tasks[2].kanbanColumn,'custom');
 assert.equal(run("lifeDeleteColumn(state,'p','done')"),false);
 assert.deepEqual(run("lifeBoardColumns(state.projects[0]).map(c=>c.name)"),['Planejar','Feito']);
});
test('kanban: status geral independente das etapas; arrastar projeto não conclui atividades',()=>{
 const run=boardHarness();
 const result=run(`let state={projects:[{id:'p'}],tasks:[{id:'t',project:'p',done:false}]};lifeMoveProjectColumn(state,'p','done');state`);
 assert.equal(result.projects[0].kanbanStatus,'done');assert.equal(result.tasks[0].done,false);
 assert.equal(run("lifeProjectLane(state,state.projects[0])"),'done');
});
test('kanban: colunas inválidas, duplicadas e cores perigosas são filtradas',()=>{
 const run=boardHarness();
 assert.deepEqual(run(`lifeBoardColumns({kanbanColumns:[{id:'custom',name:'Revisar',color:'url(javascript:alert(1))'},{id:'custom',name:'Duplicada'},{id:'bad" id',name:'Inválida'}]}).map(c=>[c.id,c.color])`),[['todo','#8ca5dc'],['custom','#8ca5dc'],['done','#83b6a4']]);
});
test('offline: primeiro acesso online guarda snapshot confirmado vinculado à conta',async()=>{
 const h=harness({remote:entry('original')});await h.start();
 const cache=JSON.parse(h.map.get('life-offline-base-test-user'));
 assert.equal(cache.owner,'test-user');assert.equal(cache.state.tasks[0].name,'original');assert.equal(cache.stamp,h.remote().updated_at);
 assert.equal(h.map.get('life-offline-owner'),'test-user');
});
test('offline: recarregar sem rede usa a cópia confirmada e preserva alterações locais',async()=>{
 const h=harness({remote:entry('original')});await h.start();
 const offline=harness({remote:h.remote(),initial:Object.fromEntries(h.map),networkOffline:true});
 assert.equal(offline.run('ready'),true);assert.equal(offline.run('lifeOfflineMode'),true);
 offline.edit('nova etapa offline');assert.equal(offline.writes(),0);assert.equal(offline.pending().state.tasks[0].name,'nova etapa offline');
 const reload=harness({initial:Object.fromEntries(offline.map),networkOffline:true});
 assert.equal(reload.local().tasks[0].name,'nova etapa offline');assert.equal(reload.run('revision'),1);assert.equal(reload.writes(),0);
});
test('offline: sem conta previamente confirmada ou com outro dono, não exibe dados',()=>{
 const storage={'life-owner':'other-user','life-offline-owner':'test-user','life-offline-base-test-user':JSON.stringify({owner:'test-user',stamp:'2026-12-18T10:00:00.000Z',state:state('privado'),theme:'dark'})};
 const h=harness({initial:storage,networkOffline:true});assert.equal(h.run('ready'),false);assert.equal(h.local().tasks.length,0);
 storage['life-owner']='test-user';const other=harness({initial:storage,networkOffline:true});
 assert.equal(other.run("lifeResumeOffline('other-user')"),false);
});
test('offline: volta da rede relê versão remota e envia alteração somente se base coincide',async()=>{
 const h=harness({remote:entry('original')});await h.start();
 h.setNetwork(true);h.edit('sem internet');assert.equal(h.writes(),0);h.setNetwork(false);
 await h.run('lifeReconnect()');
 assert.equal(h.remote().data.state.tasks[0].name,'sem internet');assert.equal(h.pending(),null);assert.equal(h.run('lifeOfflineMode'),false);
});
test('offline: versão divergente em outro dispositivo mantém duas cópias e bloqueia envio',async()=>{
 const h=harness({remote:entry('original')});await h.start();
 h.setNetwork(true);h.edit('meu PC');h.setRemote(entry('meu iPad','2026-12-18T12:00:00.000Z'));h.setNetwork(false);
 await h.run('lifeReconnect()');
 assert.equal(h.writes(),0);assert.equal(h.local().tasks[0].name,'meu PC');assert.equal(h.remote().data.state.tasks[0].name,'meu iPad');assert.equal(h.pending().state.tasks[0].name,'meu PC');assert.equal(h.run('conflict'),true);
});
test('offline: reconectar com outra conta bloqueia a interface e preserva pendências antigas',async()=>{
 const h=harness({remote:entry('original')});await h.start();h.setNetwork(true);h.edit('privado');h.setNetwork(false);h.setSession('outra-conta');
 await h.run('lifeReconnect()');
 assert.equal(h.run('ready'),false);assert.equal(h.local().tasks.length,0);assert.equal(h.pending().state.tasks[0].name,'privado');assert.equal(h.writes(),0);assert.ok(!h.map.has('life-offline-owner'));
});
test('offline: SDK ausente ou falha de rede não precisa abrir a base quando não há cache confirmado',()=>{
 const h=harness({networkOffline:true});assert.equal(h.run('ready'),false);assert.match(h.status(),/Conecte-se/);
});
test('offline: leitura remota falha enquanto cache local existe, sem perder pendência',async()=>{
 const h=harness({remote:entry('original')});await h.start();h.setNetwork(true);h.edit('pendente');h.setNetwork(false);h.setReadFailed(true);
 await h.run('lifeReconnect()');assert.equal(h.run('lifeOfflineMode'),true);assert.equal(h.pending().state.tasks[0].name,'pendente');assert.equal(h.writes(),0);
});
test('service worker: cache somente shell e SDK, nunca requisições de API ou autenticação',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../sw.js'),'utf8');
 const events={},stored=new Map(),calls=[];let fail=false;
 const cache={put:async(k,v)=>stored.set(k,v),match:async k=>stored.get(k)};
 const scope='https://oleviaguiar.github.io/life/';
 const context=vm.createContext({URL,Request,Response,AbortController,setTimeout,clearTimeout,
  self:{registration:{scope},addEventListener:(type,cb)=>events[type]=cb,skipWaiting:async()=>{},clients:{claim:async()=>{}}},
  caches:{open:async()=>cache,keys:async()=>['other-app','life-shell-old'],delete:async k=>calls.push(['delete',k])},
  fetch:async r=>{calls.push(['fetch',r.url||r]);if(fail)throw Error('offline');return new Response('<html>LIFE</html>',{headers:{'content-type':'text/html'}})}
 });
 vm.runInContext(source,context);let task;events.install({waitUntil:p=>task=p});await task;
 assert.ok(stored.has(scope+'index.html'));
 let pending;function request(req){pending=null;events.fetch({request:req,respondWith:p=>pending=p});return pending}
 assert.equal(request({method:'POST',url:'https://mkqmleuxvohqsvxqbofl.supabase.co/auth/v1/token',mode:'cors'}),null);
 assert.equal(request({method:'GET',url:'https://mkqmleuxvohqsvxqbofl.supabase.co/rest/v1/life_data',mode:'cors'}),null);
 fail=true;const offline=await request({method:'GET',url:scope,mode:'navigate'});assert.match(await offline.text(),/LIFE/);
 events.activate({waitUntil:p=>task=p});await task;assert.deepEqual(calls.filter(c=>c[0]==='delete'),[['delete','life-shell-old']]);
});

const prioritySource=script.slice(script.indexOf('// LIFE 4.1 — priorities'),script.indexOf('// LIFE 4.0 — workflow stages'));
function priorityHarness(initial={}){
 const fields=[{value:''},{value:''},{value:''}], form={querySelectorAll:()=>fields},editor={open:false,innerHTML:'',querySelector:()=>form,showModal(){this.open=true},close(){this.open=false}};
 const c=vm.createContext({initial,document:{getElementById:()=>editor},esc:v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])),projectBadge:()=>'',fields,form});
 vm.runInContext("let s={projects:['a','b','c','d','e'].map(id=>({id,name:'Projeto '+id})),tasks:[],...initial},saves=0;function save(){saves++}function lifeToast(){}"+prioritySource,c);
 return {run:code=>JSON.parse(JSON.stringify(vm.runInContext(code,c))),editor,fields,form};
}
test('prioridades: projetos existentes começam sem prioridade e a ordenação não altera os dados',()=>{
 const {run}=priorityHarness();
 assert.deepEqual(run('lifePriorityIds(s)'),[]);
 assert.deepEqual(run('lifeSortPriorities(s.projects).map(p=>p.id)'),['a','b','c','d','e']);
 assert.equal(run('lifeSetProjectPriority(s,"d",1)'),true);
 assert.equal(run('lifeSetProjectPriority(s,"b",2)'),true);
 assert.equal(run('lifeSetProjectPriority(s,"e",1)'),true);
 assert.deepEqual(run('lifePriorityIds(s)'),['e','d','b']);
 assert.deepEqual(run('lifeSortPriorities(s.projects).map(p=>p.id)'),['e','d','b','a','c']);
 assert.deepEqual(run('s.projects.map(p=>p.id)'),['a','b','c','d','e']);
});
test('prioridades: troca de posição, remoção e substituição mantêm no máximo três projetos',()=>{
 const {run}=priorityHarness({projectPriorityIds:['a','b','c']});
 assert.equal(run('lifeSetProjectPriority(s,"c",1)'),true);
 assert.deepEqual(run('lifePriorityIds(s)'),['c','a','b']);
 assert.equal(run('lifeSetProjectPriority(s,"d",2)'),true);
 assert.deepEqual(run('lifePriorityIds(s)'),['c','d','b']);
 assert.equal(run('s.projects.length'),5);
 assert.equal(run('lifeSetProjectPriority(s,"c",0)'),true);
 assert.deepEqual(run('lifePriorityIds(s)'),['d','b']);
 assert.equal(run('lifeSetProjectPriority(s,"c",4)'),false);
 assert.equal(run('lifeSetProjectPriority(s,"invalid",1)'),false);
 assert.equal(run('lifeSetProjectPriority(s,"d",1)'),false);
});
test('prioridades: dados antigos ou inválidos não causam duplicação nem exibem projetos excluídos',()=>{
 const {run}=priorityHarness({projectPriorityIds:['deleted','b','b',{},'a','e','c']});
 assert.deepEqual(run('lifePriorityIds(s)'),['b','a','e']);
 assert.deepEqual(run('lifeSortPriorities(s.projects.filter(p=>p.id!=="b")).map(p=>p.id)'),['a','e','c','d']);
 assert.equal(run('lifeSetPriorityIds(s,["a","a","d","e","c"])'),true);
 assert.deepEqual(run('lifePriorityIds(s)'),['a','d','e']);
 assert.deepEqual(run('s.projectPriorityIds'),['a','d','e']);
});
test('prioridades: gerenciador com três seletores troca posições e só aplica ao salvar',()=>{
 const {run,editor,fields,form}=priorityHarness({projectPriorityIds:['a','b','c']});
 run('lifeOpenPriorities();true');
 assert.equal(editor.open,true);assert.deepEqual(fields.map(f=>f.value),['a','b','c']);
 fields[0].value='c';fields[0].onchange();
 assert.deepEqual(fields.map(f=>f.value),['c','b','a']);
 assert.deepEqual(run('lifePriorityIds(s)'),['a','b','c']);
 fields[1].value='';fields[1].onchange();
 form.onsubmit({preventDefault(){}});
 assert.equal(editor.open,false);assert.deepEqual(run('lifePriorityIds(s)'),['c','a']);assert.equal(run('saves'),1);
});
test('prioridades: alfinete individual informa a substituição quando vagas estão ocupadas',()=>{
 const {run,editor,form}=priorityHarness({projectPriorityIds:['a','b','c']});
 run('lifeOpenPriority("d");true');
 assert.match(editor.innerHTML,/Substituir Projeto b/);assert.match(editor.innerHTML,/Nenhum projeto será excluído/);
 form.onsubmit({preventDefault(){},target:{elements:{rank:{value:'2'}}}});
 assert.deepEqual(run('lifePriorityIds(s)'),['a','d','c']);assert.equal(run('saves'),1);
 assert.match(run('lifePriorityButton(s.projects[3])'),/is-priority/);
 assert.match(run('lifePriorityBadge(s.projects[3])'),/2ª prioridade/);
 assert.equal(run('lifePriorityBadge(s.projects[1])'),'');
});
test('prioridades: acesso rápido Kanban respeita filtros e a ordem sem modificar a coluna',()=>{
 const {run}=priorityHarness({projectPriorityIds:['e','d','b']});
 const strip=run('lifePriorityBoardStrip(s.projects.filter(p=>p.id!=="d"))');
 assert.ok(strip.indexOf('Projeto e')<strip.indexOf('Projeto b'));
 assert.doesNotMatch(strip,/Projeto d/);
 assert.match(strip,/1ª prioridade/);assert.match(strip,/3ª prioridade/);
 assert.match(script,/function projects\(items=s.projects.filter\(belongs\)\)\{\s*return lifeSortPriorities\(items\)/);
 assert.match(script,/function dashboardProjects\(\)\{\s*const projects=lifeSortPriorities/);
 assert.match(script,/entries=detail\?s.tasks.filter\(t=>t.project===p.id\):lifeSortPriorities/);
});
test('prioridades: exclusão de projeto remove referência sem alterar as outras prioridades',()=>{
 const a=script.indexOf('function taskDeleteButton('),b=script.indexOf('function taskForm(',a);
 const c=vm.createContext({confirm:()=>true});
 vm.runInContext("let projectFocus='a',saves=0,s={projects:[{id:'a'},{id:'b'},{id:'c'}],tasks:[{id:'t',project:'a'}],projectPriorityIds:['a','c','b']};function save(){saves++}"+script.slice(a,b)+prioritySource,c);
 assert.equal(vm.runInContext("del('projects','a')",c),true);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(lifePriorityIds(s))',c)),['c','b']);
 assert.equal(vm.runInContext('s.tasks.length',c),1);assert.equal(vm.runInContext('saves',c),1);
});
test('prioridades: persistem em snapshots e sincronizam após edição offline',async()=>{
 const data=entry('original');data.data.state.projects=[{id:'a'},{id:'b'},{id:'c'}];
 const h=harness({remote:data});await h.start();h.run(prioritySource);
 h.setNetwork(true);h.run('lifeSetProjectPriority(s,"c",1);lifeSetProjectPriority(s,"a",2);queueCloud()');
 assert.deepEqual(h.pending().state.projectPriorityIds,['c','a']);assert.equal(h.writes(),0);
 const reload=harness({remote:h.remote(),initial:Object.fromEntries(h.map),networkOffline:true});
 reload.run(prioritySource);assert.deepEqual(reload.local().projectPriorityIds,['c','a']);
 reload.setSession('test-user');reload.setNetwork(false);await reload.run('lifeReconnect()');
 assert.deepEqual(reload.remote().data.state.projectPriorityIds,['c','a']);
 assert.equal(reload.pending(),null);
});

test('áreas antigas permanecem nos dados sem aparecer nos formulários ou filtrar as páginas',()=>{
 assert.doesNotMatch(script,/Área da vida|areaField\(|areaBar\(|areaFilter/);
 assert.doesNotMatch(script,/\[t.date,taskTimeLabel\(t\),t.category,project\]/);
 assert.match(script,/function belongs\(\)\{return true\}/);
 assert.match(script,/Object.assign\(x,values\)/);
 assert.match(script,/if\(l\)Object.assign\(l,a\)/);
 assert.match(script,/function categoryField\(/);
 const create=script.slice(script.indexOf('function taskForm('),script.indexOf('function addTask('));
 const c=vm.createContext({s:{projects:[]},today:()=> '2026-12-31',scheduleFields:()=> '<input name="date">',lifeActivityPicker:()=> '<input name="color">'});
 vm.runInContext(create,c);
 const form=vm.runInContext('taskForm()',c);
 assert.doesNotMatch(form,/name="category"/);assert.match(form,/name="project"/);
});
test('lembretes apresentam apenas a lista e os filtros e o botão de adição abre o editor',()=>{
 const a=script.indexOf('function reminderView('),b=script.indexOf('const weekDayNames=',a);
 const c=vm.createContext({s:{tasks:[{id:'x',name:'Lembrete de teste',category:'Vida antiga',done:false}]},reminderFilter:'pending',belongs:()=>true,tasks:items=>items.map(t=>t.name).join('')});
 vm.runInContext(script.slice(a,b),c);
 const h=vm.runInContext('reminderView()',c);
 assert.doesNotMatch(h,/<form|life-reminder-inline|Nova atividade|Vida antiga/);
 assert.match(h,/Pendentes/);assert.match(h,/Lembrete de teste/);
 assert.match(script,/class="life-quick-create"[^>]+onclick="lifeQuickActivity\(\)"/);
 assert.match(script,/function lifeQuickActivity\(\)\{\s*const d=page===2\?calendarFocus:today\(\);openCalendarTask\(d\)/);
});
test('calendário desktop ajusta as 24 horas à tela e permite ampliar quando necessário',()=>{
 const a=script.indexOf('const weekDayNames='),b=script.indexOf('function projectDetails(',a);
 let desktop=true;
 const c=vm.createContext({render(){},today:()=> '2026-12-31',matchMedia:()=>({matches:desktop}),date:d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'),dayTasks:()=>[],lifeDropAttributes:()=>'',lifeMobileWeekStrip:()=>'',lifeMobileMonthButton:()=>'',calendarEvents:()=>'',esc:x=>String(x)});
 vm.runInContext("let calendarMode='week',calendarFocus='2026-12-31',lifeCalendarDensity='fit';"+script.slice(a,b),c);
 const run=x=>vm.runInContext(x,c);
 assert.equal(run('lifeCalendarFitted()'),true);
 const grid=run('calendarTimeline()');
 assert.equal((grid.match(/class="timeline-column /g)||[]).length,7);
 assert.equal((grid.match(/<span style="top:/g)||[]).length,24);
 assert.match(grid,/>00:00</);assert.match(grid,/>23:00</);
 assert.match(grid,/data-scroll-key="week-2026-12-28-fit"/);
 assert.match(run('lifeCalendarZoomButton()'),/Ampliar horários/);
 run('lifeToggleCalendarDensity()');assert.equal(run('lifeCalendarFitted()'),false);
 assert.match(run('calendarTimeline()'),/data-scroll-key="week-2026-12-28-detail"/);
 assert.match(run('lifeCalendarZoomButton()'),/Ajustar calendário à tela/);
 run("lifeToggleCalendarDensity();calendarMode='day'");
 assert.equal((run('calendarTimeline()').match(/class="timeline-column /g)||[]).length,1);
 desktop=false;assert.equal(run('lifeCalendarFitted()'),false);
 run("calendarMode='month';calendarFocus='2027-05-15'");
 assert.match(run('calendarMonth()'),/--month-weeks:6/);
 assert.equal((run('calendarMonth()').match(/class="day month-cell /g)||[]).length,42);
 assert.equal(run('lifeCalendarZoomButton()'),'');
 assert.match(html,/@media\(min-width:900px\) and \(min-height:520px\) and \(pointer:fine\)/);
 assert.match(html,/\.life-calendar-fit \.timeline-body\{flex:1 1 0;min-height:0;height:auto\}/);
 assert.match(html,/\.life-calendar-fit \.timeline-scroll\{overflow-x:auto;overflow-y:hidden\}/);
 assert.match(html,/grid-template-rows:26px repeat\(var\(--month-weeks\),minmax\(0,1fr\)\)/);
});

test('atividades apresentam sete tipos com cores fixas e azul sem tipo por padrão',()=>{
 const f=script.slice(script.indexOf('const lifeActivityTypes='),script.indexOf('function editItem('));
 const c=vm.createContext({validColor:(v,f)=>/^#[0-9a-f]{6}$/i.test(v)?v:f,esc:x=>String(x)});
 vm.runInContext(f,c);
 const run=x=>vm.runInContext(x,c);
 assert.deepEqual(JSON.parse(run('JSON.stringify(lifeActivityTypes)')),[
 ['#50b991','Igreja'],['#d8bf56','Trabalho e esforço (AL)'],['#db83ad','Vida devocional'],['#e5a255','Faculdade e estudo'],['#e16b70','Produção musical'],['#538af0','Sem tipo'],['#8fc7ec','Lazer']]);
 const markup=run('lifeActivityPicker()');
 assert.equal((markup.match(/type="radio"/g)||[]).length,7);
 assert.equal((markup.match(/ checked /g)||[]).length,1);
 assert.match(markup,/value="#538af0" checked aria-label="Sem tipo"/);
 assert.match(run("lifeActivityPicker('#db83ad')"),/value="#db83ad" checked aria-label="Vida devocional"/);
 const legacy=run("lifeActivityPicker('#11aa33')");
 assert.match(legacy,/value="#11aa33" checked aria-label="Cor atual"/);
 assert.equal((legacy.match(/type="radio"/g)||[]).length,8);
 assert.match(script,/\$\{project\?picker\(projectColor\(x\)\):lifeActivityPicker\(taskColor\(x\)\)\}/);
 assert.match(script,/function taskForm\(.*?\$\{lifeActivityPicker\(\)\}/);
 assert.match(script,/const names=\['Visão geral','Atividades','Calendário'/);
 assert.doesNotMatch(script,/Lembretes|Ver lembretes|Novo lembrete/);
});

function ledgerHarness(money=[],rules=[]){
 const start=script.indexOf('function lifeMonthLedger('),end=script.indexOf('function shift(',start);
 const valid=script.slice(script.indexOf('function lifeValidDate('),script.indexOf('function lifeMonthAdd('));
 const c=vm.createContext({date:d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'),s:{money,moneyRules:rules},month:new Date(2027,0,1),today:()=> '2027-01-01',brl:n=>String(n),lifeMonthSeries:()=>[{out:0}],spending:(m,out)=>'MONTHLY SPENDING '+out,ring:()=>'',pct:()=>0,tasks:()=>'',dashboardWeek:()=>'',dashboardProjects:()=>''});
 vm.runInContext(valid+script.slice(start,end),c);
 const overview=script.slice(script.indexOf('function overviewView('),script.indexOf('function render(',script.indexOf('function overviewView(')));
 const card=script.slice(script.indexOf('function finance(){'),script.indexOf('function openDay(',script.indexOf('function finance(){')));
 const comparison=script.slice(script.indexOf('function financeComparison('),script.indexOf('let lifeHistoryCategory=',script.indexOf('function financeComparison(')));
 vm.runInContext(overview+card+comparison,c);
 return x=>vm.runInContext(x,c);
}
test('saldo de dezembro é transportado para janeiro; receitas, gastos e lançamentos continuam mensais',()=>{
 const run=ledgerHarness([
  {id:'nov',date:'2026-11-30',type:'Receita',value:1200},
  {id:'dec1',date:'2026-12-01',type:'Receita',value:5000},
  {id:'dec2',date:'2026-12-31',type:'Despesa',value:4200},
  {id:'jan1',date:'2027-01-01',type:'Receita',value:100},
  {id:'jan2',date:'2027-01-01',type:'Despesa',value:600},
  {id:'future',date:'2027-03-01',type:'Receita',value:9900}
 ],[{type:'Despesa',value:800,startDate:'2027-01-01'}]);
 assert.equal(run("lifeMonthLedger(s,'2026-12').balance"),2000);
 assert.equal(run("lifeMonthLedger(s,'2027-01').opening"),2000);
 assert.equal(run('totals().inc'),100);
 assert.equal(run('totals().out'),600);
 assert.equal(run('totals().balance'),1500);
 assert.equal(run("totals().a.map(x=>x.id).join(',')"),'jan1,jan2');
 assert.equal(run("lifeMonthLedger(s,'2027-02').balance"),1500);
 assert.equal(run("lifeMonthLedger(s,'2027-02').a.length"),0);
 assert.equal(run('s.money.length'),6);
 const summary=run('financeComparison()'),dashboard=run('overviewView([])'),ring=run('finance()');
 assert.match(summary,/Saldo acumulado<\/small><h2 class="">1500<\/h2><small>Saldo anterior: 2000/);
 assert.match(dashboard,/Saldo acumulado<\/small><b class="">1500/);
 assert.match(dashboard,/MONTHLY SPENDING 600/);
 assert.match(ring,/Saldo acumulado<\/small><b class="">1500/);
 assert.match(ring,/MONTHLY SPENDING 600/);
});
test('saldo negativo também atravessa meses vazios; edição e exclusão de lançamentos antigos recalculam tudo',()=>{
 const run=ledgerHarness([{id:'old',date:'2026-12-31',type:'Despesa',value:90.10},{id:'current',date:'2027-01-01',type:'Receita',value:10.05}]);
 assert.equal(run('totals().opening'),-90.10);
 assert.equal(run('totals().balance'),-80.05);
 assert.match(run('financeComparison()'),/class="negative">-80.05/);
 assert.equal(run("lifeMonthLedger(s,'2027-06').balance"),-80.05);
 run('s.money[0].value=5.02');assert.equal(run('totals().balance'),5.03);
 run('s.money.splice(0,1)');assert.equal(run('totals().balance'),10.05);
 assert.equal(run("lifeMonthLedger(s,'2026-11').balance"),0);
});
