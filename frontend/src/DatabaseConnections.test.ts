import {createApp,nextTick,reactive,type App} from 'vue'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import ConnectionDialog from './ConnectionDialog.vue'
import Workspace from './App.vue'
import QueryEditor from './QueryEditor.vue'
import {defaults,installNativeBridge} from './api'
import {databaseEngines,newConnectionFor} from './databaseEngines'
let app:App|undefined,root:HTMLDivElement
async function settle(){for(let i=0;i<20;i++){await nextTick();await Promise.resolve()}}
function button(text:string){const b=Array.from(root.querySelectorAll('button')).find(b=>b.textContent?.trim()===text);if(!b)throw Error(text);return b}
beforeEach(()=>{root=document.createElement('div');document.body.append(root);localStorage.clear();vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})})
afterEach(()=>{app?.unmount();root.remove();delete window.go;installNativeBridge(undefined);vi.unstubAllGlobals()})
it.each(databaseEngines)('opens $label settings with fixed matching defaults and no type dropdown',async(engine)=>{
 const model=reactive(newConnectionFor(engine.value)!),pick=vi.fn(async()=> 'test-only.db');window.go={main:{App:{SelectSQLiteFile:pick} as never}}
 app=createApp(ConnectionDialog,{model,busy:'',errors:{},result:null,error:'',editing:false,connectOnSave:false,fatal:false,groups:[]});app.mount(root);await settle()
  expect(root.querySelector('#connection-engine')).toBeNull();expect(root.querySelector('h2')?.textContent).toContain(engine.label)
  expect(root.querySelector('.dialog-titlebar svg')?.getAttribute('data-database-engine')).toBe(engine.value);expect(root.querySelector('.connection-route svg')?.getAttribute('data-database-engine')).toBe(engine.value)
  expect(model.engine).toBe(engine.value);expect(model.port).toBe(engine.port);expect(model.username).toBe(engine.user);expect(model.database).toBe(engine.database)
  if(engine.value==='sqlite'){expect(root.querySelector('#connection-host')).toBeNull();root.querySelector<HTMLButtonElement>('[aria-label="选择 SQLite 文件"]')!.click();await settle();expect(model.filePath).toBe('test-only.db')}
  else expect(root.querySelector('#connection-host')).not.toBeNull()
  if(!['mysql','mariadb'].includes(engine.value))expect(Array.from(root.querySelectorAll('[role=tab]')).map(t=>t.textContent)).not.toContain('SSH')
 if(engine.value==='mongodb'){button('数据库').click();await settle();expect(root.querySelector('#mongo-authdb')).not.toBeNull();expect(model.authDatabase).toBe('admin')}
})
it.each(['sqlite','postgresql','sqlserver','oracle','mongodb'])('browses %s with its native preview instead of MySQL table editing and schema menus',async(engine)=>{
 const query=engine==='mongodb'?'{"find":"items"}':'SELECT * FROM items';const execute=vi.fn(async()=>({results:[],completed:1,error:'',text:''}))
 window.go={main:{App:{ListConnections:vi.fn(async()=>[{...defaults(),engine,id:'qa',name:'QA'}]),ListGroups:vi.fn(async()=>[]),ListSessions:vi.fn(async()=>[{id:'qa',databases:['test'],connected:true}]),ConfigPath:vi.fn(async()=>''),ListObjects:vi.fn(async()=>({objects:[{name:'items',kind:'tables',query}],truncated:false})),DatabaseAdmin:execute} as never}}
 app=createApp(Workspace);app.mount(root);await settle();root.querySelector('.tree-connection')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();root.querySelector('.tree-database')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle()
 root.querySelector('.object-table tbody tr')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();expect(root.querySelector('.connection-context-menu')?.textContent).not.toContain('设计表')
 root.querySelector('.object-table tbody tr')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();expect(root.querySelector<HTMLTextAreaElement>('[aria-label="SQL 编辑器"]')?.value).toBe(query);expect(root.querySelector('.table-data-editor')).toBeNull();expect(root.querySelector('.query-editor-target svg')?.getAttribute('data-database-engine')).toBe(engine)
 button('执行（选中或全部）').click();await settle();expect(execute).toHaveBeenCalledWith(expect.any(String),'qa','test',{operation:'query',sql:query});expect(root.querySelector('.query-editable-result')).toBeNull()
})
it('keeps a PostgreSQL SELECT on the raw-query route without probing MySQL metadata',async()=>{
 const execute=vi.fn(async()=>({results:[{columns:['id'],rows:[['9007199254740993123']],affected:'',truncated:false}],completed:1,error:'',text:''}));window.go={main:{App:{DatabaseAdmin:execute} as never}}
 app=createApp(QueryEditor,{profile:{...defaults(),id:'qa',engine:'postgresql'},database:'postgres',initialSQL:'SELECT id FROM users',active:true,connected:true});app.mount(root);await settle();button('执行（选中或全部）').click();await settle()
 expect(execute).toHaveBeenCalledTimes(1);expect(root.textContent).toContain('9007199254740993123');expect(root.querySelector('.query-editable-result')).toBeNull()
})

it('opens a Redis database on click, browses namespaces and saves a key and value',async()=>{
 const key={id:'6b',name:'users:1',type:'string',encoding:'text',preview:'before',size:64,ttl:-1}
 let savedValue='before', current=key
 const execute=vi.fn(async(_task,_id,_db,request)=>{
  const {operation,redis}=request
  const result={results:[],completed:1,error:'',text:''}
  if(operation==='redis-list')return {...result,redis:{keys:[current],cursor:'0'}}
  if(operation==='redis-read')return {...result,redis:{detail:{key:current,value:savedValue,encoding:'text',version:'before-version'}}}
  if(operation==='redis-save'){savedValue=redis.value;return {...result,redis:{saved:true}}}
  current={...key,id:'6c',name:redis.name}
  return {...result,redis:{renamed:current}}
 })
 window.go={main:{App:{ListConnections:vi.fn(async()=>[{...defaults(),engine:'redis',id:'qa',name:'Redis QA'}]),ListGroups:vi.fn(async()=>[]),ListSessions:vi.fn(async()=>[{id:'qa',databases:['2'],connected:true}]),ConfigPath:vi.fn(async()=>''),DatabaseAdmin:execute} as never}}
 app=createApp(Workspace);app.mount(root);await settle()
 root.querySelector('.tree-connection')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle()
 root.querySelector<HTMLButtonElement>('.tree-database')!.click();await settle()
 expect(root.querySelector('.redis-grid thead')?.textContent).toBe('键类型值大小TTL')
 button('users').click()
 await settle()
 button('1').click()
 await settle()
 const update=(label:string,value:string)=>{
  const input=root.querySelector<HTMLInputElement|HTMLTextAreaElement>('[aria-label="'+label+'"]')!
  input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}))
 }
 update('值','after');await settle();button('保存值').click();await settle()
 expect(execute).toHaveBeenCalledWith(expect.any(String),'qa','2',{operation:'redis-save',redis:{key:'6b',value:'after',encoding:'text',version:'before-version'}})
 update('键名','users:renamed');await settle();button('保存键名').click();await settle()
 expect(execute).toHaveBeenCalledWith(expect.any(String),'qa','2',{operation:'redis-rename',redis:{key:'6b',name:'users:renamed',encoding:'text'}})
 expect(root.querySelector('.redis-grid tbody')?.textContent).toContain('users:renamed')
})
