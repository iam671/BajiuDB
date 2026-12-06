import {createApp,nextTick,type App} from 'vue'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import Workspace from './App.vue'
import {defaults,type AdminRequest,type QueryResult} from './api'
let app:App|undefined,root:HTMLDivElement,admin:ReturnType<typeof vi.fn>,list:ReturnType<typeof vi.fn>,names:string[],fail:boolean
const original=['alpha','beta','odd`table']
async function settle(){for(let i=0;i<20;i++){await nextTick();await Promise.resolve()}}
const rows=()=>Array.from(root.querySelectorAll<HTMLElement>('.object-table tbody tr'))
const selected=()=>rows().filter(row=>row.classList.contains('selected')).map(row=>row.dataset.objectKey)
function button(text:string,scope:ParentNode=root){return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(button=>button.textContent?.trim()===text)!}
async function click(index:number,options:MouseEventInit={}){rows()[index]!.dispatchEvent(new MouseEvent('click',{bubbles:true,...options}));await settle()}
beforeEach(()=>{
 localStorage.clear();names=[...original];fail=false;root=document.createElement('div');document.body.append(root);vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}})
 list=vi.fn(async(_id,db)=>({objects:(db==='qa_db'?names:['other_table']).map(name=>({name,kind:'tables',engine:'InnoDB'})),truncated:false}))
 admin=vi.fn(async()=>{names=fail?['beta','odd`table']:[];return {completed:fail?0:1,error:fail?'Foreign key constraint failure':'',results:[],text:''}})
 window.go={main:{App:{ListConnections:vi.fn(async()=>[{...defaults(),id:'qa',name:'QA'}]),ListGroups:vi.fn(async()=>[]),ListSessions:vi.fn(async()=>[{id:'qa',databases:['qa_db','other_db'],connected:true,connectedAt:'qa-session'}]),ConfigPath:vi.fn(async()=>''),ListObjects:list,DatabaseAdmin:admin} as never}}
})
afterEach(()=>{app?.unmount();root.remove();delete window.go;vi.unstubAllGlobals()})
async function mount(){app=createApp(Workspace);app.mount(root);await settle();root.querySelector('.tree-connection')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();root.querySelector('.tree-database')!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle()}
it('supports Ctrl/Shift selection and preserves the group on right click; cancel never deletes',async()=>{
 await mount();await click(0);await click(2,{ctrlKey:true});expect(selected()).toEqual(['alpha','odd`table']);await click(0,{ctrlKey:true});expect(selected()).toEqual(['odd`table']);await click(0);await click(2,{shiftKey:true});expect(selected()).toEqual(original)
 rows()[1]!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();expect(selected()).toEqual(original);button('删除表',root.querySelector('[role="menu"]')!).click();await settle();expect(Array.from(root.querySelectorAll('.confirmation-items li')).map(n=>n.textContent)).toEqual(original);expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('qa_db');expect(admin).not.toHaveBeenCalled();button('取消').click();await settle();expect(admin).not.toHaveBeenCalled();expect(selected()).toEqual(original)
})
it('deletes exactly the confirmed names in one quoted SQL statement then refreshes the table list',async()=>{
 await mount();await click(0);await click(2,{shiftKey:true});button('删除表',root.querySelector('.object-toolbar')!).click();await settle();button('删除表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(admin).toHaveBeenCalledOnce();expect(admin).toHaveBeenCalledWith(expect.any(String),'qa','qa_db',{operation:'query',sql:'DROP TABLE `qa_db`.`alpha`, `qa_db`.`beta`, `qa_db`.`odd``table`;'});expect(rows()).toHaveLength(0);expect(list).toHaveBeenCalledTimes(2)
})
it('refreshes after a partial server failure and clears the old selection before a retry',async()=>{
 fail=true;await mount();await click(0);await click(1,{ctrlKey:true});button('删除表',root.querySelector('.object-toolbar')!).click();await settle();button('删除表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(rows().map(n=>n.dataset.objectKey)).toEqual(['beta','odd`table']);expect(selected()).toEqual([]);expect(root.textContent).toContain('Foreign key constraint failure');expect(root.textContent).toContain('部分表可能已删除');expect(button('删除表',root.querySelector('.object-toolbar')!).disabled).toBe(true)
})
it('clears selections when filtering or switching database and supports icon-view select all',async()=>{
 await mount();await click(0);await click(2,{shiftKey:true});const filter=root.querySelector<HTMLInputElement>('[aria-label="筛选对象"]')!;filter.value='beta';filter.dispatchEvent(new Event('input',{bubbles:true}));await settle();expect(selected()).toEqual([]);expect(button('删除表',root.querySelector('.object-toolbar')!).disabled).toBe(true)
 filter.value='';filter.dispatchEvent(new Event('input',{bubbles:true}));await settle();root.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!.click();await settle();const icons=root.querySelectorAll<HTMLButtonElement>('.object-icon-grid>button');icons[0]!.dispatchEvent(new MouseEvent('click',{bubbles:true}));icons[0]!.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true,bubbles:true,cancelable:true}));await settle();expect(root.querySelectorAll('.object-icon-grid>button.selected')).toHaveLength(3)
 root.querySelectorAll('.tree-database')[1]!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();expect(root.querySelectorAll('.object-icon-grid>button.selected')).toHaveLength(0);expect(admin).not.toHaveBeenCalled()
})
it('clears selection on blank/outside clicks while keeping it for table actions and confirmation',async()=>{
 await mount();await click(0);await click(1,{ctrlKey:true});root.querySelector('.application-statusbar')!.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}));await settle();expect(selected()).toEqual([])
 await click(0);await click(1,{ctrlKey:true});const remove=button('删除表',root.querySelector('.object-toolbar')!);remove.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}));remove.click();await settle();expect(root.querySelectorAll('.confirmation-items li')).toHaveLength(2);button('取消').click();await settle();expect(selected()).toEqual(['alpha','beta'])
 const viewport=root.querySelector<HTMLElement>('.object-list-scroll')!;viewport.getBoundingClientRect=()=>new DOMRect(0,0,500,400);Object.defineProperties(viewport,{clientWidth:{value:500},clientHeight:{value:400}});viewport.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:200,clientY:200,detail:1}));await settle();expect(selected()).toEqual([]);expect(admin).not.toHaveBeenCalled()
})
it('offers clear-table on actual table menus only, confirms the exact target and preserves the schema',async()=>{
 admin.mockImplementation(async()=>({completed:1,error:'',results:[],text:''}));await mount()
 const target=rows()[2]!;target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle();expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('odd`table');expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('重置自动递增值');expect(admin).not.toHaveBeenCalled();button('取消').click();await settle();expect(admin).not.toHaveBeenCalled()
 target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle();button('清空表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(admin).toHaveBeenCalledExactlyOnceWith(expect.any(String),'qa','qa_db',{operation:'query',sql:'TRUNCATE TABLE `qa_db`.`odd``table`;'});expect(rows().map(row=>row.dataset.objectKey)).toEqual(original)
 root.querySelector('.tree-category')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();expect(root.querySelector('[role="menu"]')?.textContent).not.toContain('清空表')
})
it('rechecks the connection before clear-table confirmation executes',async()=>{
 vi.useFakeTimers()
 try{
  await mount();rows()[0]!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle()
  window.go!.main.App.ListSessions=vi.fn(async()=>[]);await vi.advanceTimersByTimeAsync(15000);await settle();button('清空表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(admin).not.toHaveBeenCalled();expect(root.textContent).toContain('连接或工作状态已变化')
 }finally{vi.useRealTimers()}
})
it('refreshes after clear-table server errors without disabling foreign keys',async()=>{
 admin.mockImplementation(async()=>({completed:0,error:'foreign key rejected',results:[],text:''}));await mount();rows()[0]!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle();button('清空表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(admin).toHaveBeenCalledOnce();expect(admin.mock.calls[0]![3].sql).toBe('TRUNCATE TABLE `qa_db`.`alpha`;');expect(list).toHaveBeenCalledTimes(2);expect(root.querySelector('.navigation-error')?.textContent).toContain('foreign key rejected');expect(rows()).toHaveLength(3)
})
it('shows progress outside the locked workspace and can cancel an outstanding clear request',async()=>{
 let finish!:(value:unknown)=>void
 admin.mockImplementation(()=>new Promise(resolve=>{finish=resolve}));const cancel=vi.fn(async()=>{finish({completed:0,error:'request cancelled',results:[]})});window.go!.main.App.CancelDatabaseTask=cancel
 await mount();rows()[0]!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle();button('清空表',root.querySelector('[role="alertdialog"]')!).click();await settle()
 const progress=root.querySelector('.clear-table-progress')!;expect(progress.closest('[inert]')).toBeNull();expect(root.querySelector('.desktop-workspace')?.hasAttribute('inert')).toBe(true);button('停止',progress).click();await settle();expect(cancel).toHaveBeenCalledWith(admin.mock.calls[0]![0]);expect(root.querySelector('.clear-table-progress')).toBeNull();expect(root.querySelector('.desktop-workspace')?.hasAttribute('inert')).toBe(false);expect(root.querySelector('.navigation-error')?.textContent).toContain('request cancelled')
})
it('refreshes an open data tab after clearing, and protects its unsaved changes on the next attempt',async()=>{
 let cleared=false
 const result=(columns:string[],rows:(string|null)[][]):QueryResult=>({columns,rows,affected:'0',truncated:false})
 admin.mockImplementation(async(_task:string,_id:string,_db:string,req:AdminRequest)=>{
  const sql=req.sql??''
  if(sql.startsWith('SHOW FULL'))return {completed:4,error:'',results:[result(['Field','Type','Null','Key','Default','Extra','Comment'],[['id','int','NO','PRI',null,'',''],['value','varchar(50)','YES','',null,'','']]),result(['Non_unique','Key_name','Seq_in_index','Column_name','Index_type'],[['0','PRIMARY','1','id','BTREE']]),result([],[]),result([],[])]}
  if(sql.startsWith('TRUNCATE')){cleared=true;return {completed:1,error:'',results:[]}}
  return {completed:1,error:'',results:[result(['id','value'],cleared?[]:[['1','original']])]}
 })
 await mount();rows()[0]!.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await settle();expect(root.querySelectorAll('.table-data-grid tr[aria-selected]')).toHaveLength(1)
 const context=async()=>{root.querySelector('.tree-table')!.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));await settle();button('清空表',root.querySelector('[role="menu"]')!).click();await settle()}
 await context();button('清空表',root.querySelector('[role="alertdialog"]')!).click();await settle();expect(root.querySelectorAll('.table-data-grid tr[aria-selected]')).toHaveLength(0);expect(root.querySelector('.table-data-editor')).not.toBeNull()
 const data=root.querySelector('.table-data-editor')!;button('新增',data).click();await settle();await context();expect(root.querySelector('[role="alertdialog"]')).toBeNull();expect(root.querySelector('.navigation-error')?.textContent).toContain('未保存修改');expect(admin.mock.calls.filter(call=>call[3].sql?.startsWith('TRUNCATE'))).toHaveLength(1)
})
