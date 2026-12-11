import {createApp,nextTick,type App} from 'vue'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import Workspace from './App.vue'
import {defaults,type AdminRequest} from './api'
vi.mock('./TableDesigner.vue',()=>({default:{props:['profile','database'],emits:['dirty'],template:'<section class="qa-design"><span>{{profile.name}} / {{database}}</span><button @click="$emit(\'dirty\',true)">修改设计草稿</button></section>'}}))
type AdminCall=(task:string,id:string,database:string,request:AdminRequest)=>Promise<unknown>
let app:App|undefined,root:HTMLDivElement,admin:ReturnType<typeof vi.fn<AdminCall>>,cancel:ReturnType<typeof vi.fn>,list:ReturnType<typeof vi.fn>,disconnect:ReturnType<typeof vi.fn>
const pending=new Map<string,(value:unknown)=>void>()
const result=(columns:string[]=[],rows:(string|null)[][]=[])=>({columns,rows,affected:'0',truncated:false})
async function settle(){for(let i=0;i<25;i++){await nextTick();await Promise.resolve()}}
const mouse=(type:string)=>new MouseEvent(type,{bubbles:true,cancelable:true})
function button(text:string,scope:ParentNode=root){return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(button=>button.textContent?.trim()===text)!}
function database(profile:string,db:string){const connection=Array.from(root.querySelectorAll('.tree-connection')).find(node=>node.textContent?.trim()===profile)!;return Array.from(connection.nextElementSibling!.querySelectorAll('.tree-database')).find(node=>node.getAttribute('title')===db)!}
async function openConnection(name:string){Array.from(root.querySelectorAll('.tree-connection')).find(node=>node.textContent?.trim()===name)!.dispatchEvent(mouse('dblclick'));await settle()}
async function menu(name:string,profile='QA',db='qa_db'){database(profile,db).dispatchEvent(mouse('contextmenu'));await settle();button(name,root.querySelector('[role="menu"]')!).click();await settle()}
function input(node:HTMLTextAreaElement|HTMLInputElement,text:string){node.value=text;node.dispatchEvent(new Event('input',{bubbles:true}))}
beforeEach(()=>{
 localStorage.clear();pending.clear();root=document.createElement('div');document.body.append(root);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 list=vi.fn(async()=>({objects:[{name:'items',kind:'tables',engine:'InnoDB'}],truncated:false}));disconnect=vi.fn(async()=>{})
 cancel=vi.fn(async(task:string)=>{pending.get(task)?.({completed:0,error:'cancelled',results:[],text:''});pending.delete(task)})
 admin=vi.fn(async(task,_id,_db,request)=>{
  if(request.operation==='transaction-begin')return {completed:1,error:'',results:[],text:'',transactionId:'qa-tx',transactionActive:true}
  if(request.operation==='transaction-rollback')return {completed:1,error:'',results:[],text:'',transactionActive:false}
  if(request.sql==='SELECT wait;')return new Promise(resolve=>pending.set(task,resolve))
  if(request.sql?.startsWith('SHOW FULL COLUMNS'))return {completed:4,error:'',text:'',results:[result(['Field','Type','Null','Key','Default','Extra','Comment'],[['id','int','NO','PRI',null,'',''],['name','varchar(50)','YES','',null,'','']]),result(['Table','Non_unique','Key_name','Seq_in_index','Column_name','Index_type'],[['items','0','PRIMARY','1','id','BTREE']]),result(),result()]}
  return {completed:1,error:'',text:'',results:[result(['id','name'],[['1','draft']])],transactionActive:!!request.transactionId}
 })
 window.go={main:{App:{ListConnections:vi.fn(async()=>[{...defaults(),id:'qa',name:'QA'},{...defaults(),id:'qb',name:'QB'}]),ListGroups:vi.fn(async()=>[]),ListSessions:vi.fn(async()=>[{id:'qa',databases:['qa_db','other_db'],connected:true,connectedAt:'qa'},{id:'qb',databases:['qa_db'],connected:true,connectedAt:'qb'}]),ConfigPath:vi.fn(async()=>''),ListObjects:list,DatabaseAdmin:admin,CancelDatabaseTask:cancel,Disconnect:disconnect} as never}}
})
afterEach(()=>{app?.unmount();root.remove();delete window.go;vi.unstubAllGlobals()})
async function mount(){app=createApp(Workspace);app.mount(root);await settle();await openConnection('QA');database('QA','qa_db').dispatchEvent(mouse('dblclick'));await settle()}
it('provides the exact blank-area menu, retains selection and routes find/new-table to this database',async()=>{
 await mount();root.querySelector('.object-table tbody tr')!.dispatchEvent(mouse('click'));await settle();const blank=root.querySelector('.object-list-scroll')!;blank.dispatchEvent(mouse('contextmenu'));await settle()
 expect(root.querySelectorAll('.object-table tbody tr.selected')).toHaveLength(1)
 expect(Array.from(root.querySelectorAll('[role="menu"] button')).map(node=>node.textContent?.trim())).toEqual(['新建表','导入向导','导出向导','数据字典','数据生成','运行SQL文件','在数据库中查找','刷新'])
 button('在数据库中查找',root.querySelector('[role="menu"]')!).click();await settle();expect(document.activeElement).toBe(root.querySelector('[aria-label="筛选对象"]'))
 blank.dispatchEvent(mouse('contextmenu'));await settle();button('刷新',root.querySelector('[role="menu"]')!).click();await settle();expect(list.mock.calls.at(-1)?.slice(0,2)).toEqual(['qa','qa_db'])
 blank.dispatchEvent(mouse('contextmenu'));await settle();button('新建表',root.querySelector('[role="menu"]')!).click();await settle();expect(root.querySelector('.qa-design')?.textContent).toContain('QA / qa_db')
})
it('closes every matching tab after one dirty confirmation, cancels work/rolls back, and preserves other databases/connections',async()=>{
 await mount();root.querySelector('.object-table tbody tr')!.dispatchEvent(mouse('dblclick'));await settle();button('开始事务').click();await settle()
 button('对象').click();await settle();button('新建表').click();await settle();button('修改设计草稿').click();await settle()
 await menu('新建查询');const query=root.querySelector<HTMLTextAreaElement>('.query-editor-input')!;input(query,'SELECT wait;');await settle();button('执行（选中或全部）').click();await settle();const running=admin.mock.calls.find(call=>call[3].sql==='SELECT wait;')![0]
 await menu('命令行界面');input(root.querySelector<HTMLTextAreaElement>('.sql-console textarea')!,'pending command');await settle()
 await menu('新建查询','QA','other_db');await openConnection('QB');await menu('新建查询','QB','qa_db');expect(root.querySelectorAll('.query-workspace-tab')).toHaveLength(6)
 await menu('关闭数据库');expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('4 个标签页');button('取消').click();await settle();expect(root.querySelectorAll('.query-workspace-tab')).toHaveLength(6);expect(cancel).not.toHaveBeenCalled();expect(database('QA','qa_db').getAttribute('aria-expanded')).not.toBeNull()
 await menu('关闭数据库');button('关闭数据库',root.querySelector('[role="alertdialog"]')!).click();await settle()
 expect(root.querySelectorAll('.query-workspace-tab')).toHaveLength(2);const titles=Array.from(root.querySelectorAll('.query-tab-button')).map(node=>node.getAttribute('title'));expect(titles).toEqual([expect.stringContaining('QA / other_db'),expect.stringContaining('QB / qa_db')]);expect(root.querySelector('.table-data-editor')).toBeNull();expect(root.querySelector('.qa-design')).toBeNull();expect(root.querySelector('.sql-console')).toBeNull()
 expect(cancel).toHaveBeenCalledWith(running);expect(admin).toHaveBeenCalledWith(expect.any(String),'qa','qa_db',{operation:'transaction-rollback',transactionId:'qa-tx'});expect(disconnect).not.toHaveBeenCalled();expect(database('QA','qa_db').getAttribute('aria-expanded')).toBeNull()
})
it('closes clean tabs immediately and allows reopening the database',async()=>{
 await mount();await menu('新建查询');expect(root.querySelectorAll('.query-workspace-tab')).toHaveLength(1);await menu('关闭数据库');expect(root.querySelector('[role="alertdialog"]')).toBeNull();expect(root.querySelectorAll('.query-workspace-tab')).toHaveLength(0);await menu('打开数据库');expect(database('QA','qa_db').getAttribute('aria-expanded')).toBe('true')
})
const tabButtons=()=>Array.from(root.querySelectorAll<HTMLButtonElement>('.query-tab-button'))
async function tabMenu(index:number|'objects'){
 const tab=index==='objects'?root.querySelector('#workspace-tab-objects')!:tabButtons()[index]!
 tab.dispatchEvent(mouse('contextmenu'));await settle();return root.querySelector('[role="menu"][aria-label="标签操作"]')!
}
it('removes all table tabs for a closed database, preserving the same table in another database',async()=>{
 list.mockImplementation(async()=>({objects:[{name:'items',kind:'tables',engine:'InnoDB'},{name:'second',kind:'tables',engine:'InnoDB'}],truncated:false}));await mount()
 for(const name of ['items','second']){button('对象').click();await settle();root.querySelector('[data-object-key="'+name+'"]')!.dispatchEvent(mouse('dblclick'));await settle()}
 database('QA','other_db').dispatchEvent(mouse('dblclick'));await settle();root.querySelector('[data-object-key="items"]')!.dispatchEvent(mouse('dblclick'));await settle();expect(tabButtons()).toHaveLength(3)
 await menu('关闭数据库');expect(tabButtons()).toHaveLength(1);expect(tabButtons()[0]!.getAttribute('title')).toContain('QA / other_db');expect(root.querySelectorAll('.table-data-editor')).toHaveLength(1);expect(database('QA','qa_db').getAttribute('aria-expanded')).toBeNull();expect(disconnect).not.toHaveBeenCalled()
})
it('confirms closure of a still-loading table and cancels only that tab request after acceptance',async()=>{
 const original=admin.getMockImplementation()!
 admin.mockImplementation(async(task,id,db,request)=>request.sql?.startsWith('SHOW FULL COLUMNS')?new Promise(resolve=>pending.set(task,resolve)):original(task,id,db,request))
 await mount();root.querySelector('.object-table tbody tr')!.dispatchEvent(mouse('dblclick'));await settle();const task=admin.mock.calls.find(call=>call[3].sql?.startsWith('SHOW FULL COLUMNS'))![0];await menu('关闭数据库');expect(root.querySelector('[role="alertdialog"]')).not.toBeNull();button('取消').click();await settle();expect(tabButtons()).toHaveLength(1);expect(cancel).not.toHaveBeenCalled()
 await menu('关闭数据库');button('关闭数据库',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(tabButtons()).toHaveLength(0);expect(cancel).toHaveBeenCalledExactlyOnceWith(task);expect(root.querySelector('.table-data-editor')).toBeNull()
})
it('shows the requested tab commands and closes the right-clicked inactive tab without changing the active tab',async()=>{
 await mount();await menu('新建查询');await menu('新建查询');const active=tabButtons()[1]!.id
 let context=await tabMenu(0);expect(Array.from(context.querySelectorAll('button')).map(node=>node.textContent?.trim())).toEqual(['关闭其它标签','关闭所有标签','关闭当前标签']);expect(root.querySelector('[role="tab"][aria-selected="true"]')!.id).toBe(active)
 button('关闭当前标签',context).click();await settle();expect(tabButtons()).toHaveLength(1);expect(tabButtons()[0]!.id).toBe(active)
 context=await tabMenu('objects');expect(button('关闭当前标签',context).disabled).toBe(true);button('关闭所有标签',context).click();await settle();expect(tabButtons()).toHaveLength(0);expect(root.querySelector('#workspace-tab-objects[aria-selected="true"]')).not.toBeNull();expect(root.querySelector('#workspace-panel-objects')?.getAttribute('style')).not.toContain('display: none')
})
it('closes other tabs around the menu target and retains its data and draft',async()=>{
 await mount();await menu('新建查询');const first=tabButtons()[0]!.id,inputField=root.querySelector<HTMLTextAreaElement>('.query-editor-input')!;input(inputField,'SELECT unsaved;');await settle();await menu('命令行界面');await menu('新建查询','QA','other_db')
 const context=await tabMenu(0);button('关闭其它标签',context).click();await settle();expect(root.querySelector('[role="alertdialog"]')).toBeNull();expect(tabButtons()).toHaveLength(1);expect(tabButtons()[0]!.id).toBe(first);expect(root.querySelector<HTMLTextAreaElement>('.query-editor-input')!.value).toBe('SELECT unsaved;');expect(root.querySelector('[role="tab"][aria-selected="true"]')!.id).toBe(first)
})
it('confirms a bulk close once, preserves everything on cancel, then cancels queries and rolls back transactions',async()=>{
 await mount();root.querySelector('.object-table tbody tr')!.dispatchEvent(mouse('dblclick'));await settle();button('开始事务').click();await settle();button('对象').click();await settle();button('新建表').click();await settle();button('修改设计草稿').click();await settle();await menu('新建查询');input(root.querySelector<HTMLTextAreaElement>('.query-editor-input')!,'SELECT wait;');await settle();button('执行（选中或全部）').click();await settle();const task=admin.mock.calls.find(call=>call[3].sql==='SELECT wait;')![0]
 const count=tabButtons().length;button('关闭所有标签',await tabMenu(1)).click();await settle();expect(root.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);expect(root.querySelectorAll('.confirmation-items li')).toHaveLength(count);button('取消').click();await settle();expect(tabButtons()).toHaveLength(count);expect(cancel).not.toHaveBeenCalled()
 button('关闭所有标签',await tabMenu('objects')).click();await settle();button('关闭标签',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(tabButtons()).toHaveLength(0);expect(cancel).toHaveBeenCalledWith(task);expect(admin).toHaveBeenCalledWith(expect.any(String),'qa','qa_db',{operation:'transaction-rollback',transactionId:'qa-tx'});expect(root.querySelector('#workspace-tab-objects[aria-selected="true"]')).not.toBeNull();expect(database('QA','qa_db').getAttribute('aria-expanded')).not.toBeNull()
})
it('dismisses a tab menu outside on left/right click and supports the keyboard context-menu key',async()=>{
 await mount();await menu('新建查询');await tabMenu(0);root.querySelector('.application-statusbar')!.dispatchEvent(mouse('pointerdown'));await settle();expect(root.querySelector('[role="menu"]')).toBeNull();await tabMenu(0);root.querySelector('.application-statusbar')!.dispatchEvent(mouse('contextmenu'));await settle();expect(root.querySelector('[role="menu"]')).toBeNull()
 tabButtons()[0]!.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true}));await settle();expect(root.querySelector('[aria-label="标签操作"]')).not.toBeNull();expect(document.activeElement).toBe(button('关闭所有标签',root.querySelector('[role="menu"]')!))
})
it('scrolls overflowing tabs horizontally by wheel, touchpad and arrow controls without activating another tab',async()=>{
 await mount();await menu('新建查询');await menu('新建查询');const active=tabButtons()[1]!.id,strip=root.querySelector<HTMLElement>('.object-tab-strip')!
 Object.defineProperties(strip,{clientWidth:{configurable:true,value:200},scrollWidth:{configurable:true,value:900}});strip.scrollBy=vi.fn((options?:ScrollToOptions|number)=>{strip.scrollLeft=Math.max(0,Math.min(700,strip.scrollLeft+(typeof options==='object'?options.left??0:0)));strip.dispatchEvent(new Event('scroll'))});strip.dispatchEvent(new Event('scroll'));await settle();const left=root.querySelector<HTMLButtonElement>('[aria-label="向左滚动标签"]')!,right=root.querySelector<HTMLButtonElement>('[aria-label="向右滚动标签"]')!;expect(left.disabled).toBe(true);expect(right.disabled).toBe(false)
 const wheel=new WheelEvent('wheel',{deltaY:90,bubbles:true,cancelable:true});strip.dispatchEvent(wheel);await settle();expect(strip.scrollLeft).toBe(90);expect(wheel.defaultPrevented).toBe(true);strip.dispatchEvent(new WheelEvent('wheel',{deltaX:60,bubbles:true,cancelable:true}));await settle();expect(strip.scrollLeft).toBe(150)
 right.click();await settle();expect(strip.scrollLeft).toBe(290);left.click();await settle();expect(strip.scrollLeft).toBe(150);strip.dispatchEvent(new WheelEvent('wheel',{deltaY:-1000,bubbles:true,cancelable:true}));await settle();expect(left.disabled).toBe(true);strip.dispatchEvent(new WheelEvent('wheel',{deltaY:1000,bubbles:true,cancelable:true}));await settle();expect(right.disabled).toBe(true);expect(root.querySelector('[role="tab"][aria-selected="true"]')!.id).toBe(active)
 Object.defineProperty(strip,'scrollWidth',{configurable:true,value:100});strip.scrollLeft=0;strip.dispatchEvent(new Event('scroll'));await settle();expect(root.querySelector('.workspace-tab-scroll')).toBeNull()
})
