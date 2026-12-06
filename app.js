import {cleanReasoningChoice,currentReasoning,validReasoningChoice} from './src/model-control.mjs';
import {renderReasoningChoices,reasoningLabel,capabilityEditor} from './src/model-control-ui.mjs';
import {createExtensionsUI,extensionApi,extensionApproval} from './src/extensions-ui.mjs';
import {keepWorkEvent,settleWork,responseDetails,resizePanel,verificationLabel,compactViewport} from './src/chat-presentation.mjs';
import {compactWork,hasActivity,keepAgentEvent,noteWork,timelineView} from './src/obsidian-work.mjs';
import {configureMascot,releaseMascot} from './src/dabi-mascot.mjs';
import {cleanGenerationStats,clockText,phaseLabels,statsMode,summarizeGeneration} from './src/generation-stats.mjs';
import {decodeResponseBlock,isResponseFileFence,responseFenceClosed} from './src/response-format.mjs';
import { workspaceUI } from './src/workspace-ui.mjs';
import { localFolderUI } from './src/local-folder-ui.mjs';
import {localManagerUI} from './src/local-model-manager-ui.mjs';
import {contextWindowUI} from './src/context-window-ui.mjs';
import {diagnosticsUI} from './src/diagnostics-ui.mjs';
import {createChatSaving} from './src/chat-saving.mjs';
import {personalMemoryUI,rememberCommand} from './src/personal-memory-ui.mjs';
import {imageSettingsUI} from './src/image-settings-ui.mjs';
import {agentSkillsUI} from './src/agent-skills-ui.mjs';

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const ICONS = {
    panel:'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    'panel-right':'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    layers:'<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
    activity:'<path d="M3 12h4l3-7 4 14 3-7h4"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
    minus:'<path d="M6 12h12"/>',ellipsis:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    trash:'<path d="M4 7h16m-10 4v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    x:'<path d="M18 6 6 18M6 6l12 12"/>',menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
    'square-pen':'<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M16 5l3 3M11 13l-3 1 1-3 9-9a2.12 2.12 0 0 1 3 3z"/>',
    search:'<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',settings:'<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.8 1.8-.2-.1a1.7 1.7 0 0 0-1.9-.3l-.2.1-.7 2.4h-3l-.7-2.4-.2-.1a1.7 1.7 0 0 0-1.9.3l-.2.1-1.8-1.8.1-.1A1.7 1.7 0 0 0 7.6 15l-.1-.2-2.4-.7v-3l2.4-.7.1-.2a1.7 1.7 0 0 0-.3-1.9l-.1-.1 1.8-1.8.2.1a1.7 1.7 0 0 0 1.9.3l.2-.1.7-2.4h3l.7 2.4.2.1a1.7 1.7 0 0 0 1.9-.3l.2-.1 1.8 1.8-.1.1a1.7 1.7 0 0 0-.3 1.9l.1.2 2.4.7v3l-2.4.7z" transform="translate(-.5 -.5) scale(.93)"/>',
    moon:'<path d="M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z"/>',sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    'chevron-down':'<path d="m6 9 6 6 6-6"/>','chevron-right':'<path d="m9 18 6-6-6-6"/>',
    brain:'<path d="M12 18V5a3 3 0 0 0-5.8-1.1A4 4 0 0 0 4 10a4 4 0 0 0 1 7.7A3.5 3.5 0 0 0 12 18Zm0 0V5a3 3 0 0 1 5.8-1.1A4 4 0 0 1 20 10a4 4 0 0 1-1 7.7A3.5 3.5 0 0 1 12 18Z"/><path d="M8 9a3 3 0 0 1-2 2m10-2a3 3 0 0 0 2 2M8 15a3 3 0 0 0-2-2m10 2a3 3 0 0 1 2-2"/>',
    'arrow-up-right':'<path d="M7 17 17 7M8 7h9v9"/>','arrow-up':'<path d="m5 12 7-7 7 7M12 19V5"/>',
    'arrow-down':'<path d="m5 12 7 7 7-7M12 5v14"/>',
    plus:'<path d="M12 5v14M5 12h14"/>',globe:'<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
    lightbulb:'<path d="M9 18h6m-6 4h6M9 18a7 7 0 1 1 6 0l-.5 1.5h-5z"/>','book-open':'<path d="M12 7v14M3 5a8 8 0 0 1 9 2 8 8 0 0 1 9-2v14a8 8 0 0 0-9 2 8 8 0 0 0-9-2z"/>',
    code:'<path d="m8 8-4 4 4 4m8-8 4 4-4 4m-3-12-2 16"/>',chart:'<path d="M3 3v18h18M8 17v-5m5 5V7m5 10V4"/>',
    sliders:'<path d="M4 7h16M4 17h16M9 4v6m6 4v6"/>',server:'<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',
    copy:'<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
    retry:'<path d="M20 11a8 8 0 1 0-1.3 5M20 4v7h-7"/>',edit:'<path d="M12 20h9M16 3l5 5-12 12-6 1 1-6z"/>',
    power:'<path d="M12 3v8M6.4 5.7a8 8 0 1 0 11.2 0"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m3 17 5-5 4 4 4-5 5 5"/>',
    stop:'<rect x="6" y="6" width="12" height="12" rx="2"/>',file:'<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6"/>',
    check:'<path d="M20 6 9 17l-5-5"/>', external:'<path d="M14 3h7v7m0-7-10 10M20 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5"/>',
    play:'<path d="m8 5 11 7-11 7z"/>',
    download:'<path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4"/>',
    folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.file}</svg>`;
  const icons = scope => scope.querySelectorAll('[data-icon]').forEach(e => { e.innerHTML = icon(e.dataset.icon); });
  icons(document);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]);
  const onlyLink = s => { try { const u = new URL(s); return ['https:','http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } };
  const onlyImage = s => onlyLink(s) || (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(s) ? s : '');
  const sizeFormat = size => size < 1024 ? size + ' Б' : size < 1048576 ? Math.round(size / 1024) + ' КБ' : (size/1048576).toFixed(1) + ' МБ';
  const selectionKey = 'aether-selected-model';
  const openDetails = new Set();
  const statsExpanded = new Map(), responseClocks = new WeakMap();
  const generationMode = () => statsMode(state.config?.generationStatsMode);
  const displayMode = mode=>mode==='off'?'off':'auto';
  const effortLabels = { auto:'Авто', none:'Выключено', minimal:'Минимальное', low:'Низкое', medium:'Среднее', high:'Высокое', xhigh:'Очень высокое', max:'Максимальное', on:'Включено' };
  const state = { config: null, chats: [], selected: null, models: [], modelInfo:null, catalogStatus:new Map(),
    chatId: null, attachments: [], busy: false, controller: null, streamingId: null,
    searchMode: 'auto', openActivity: new Set(), status: '', theme: localStorage.getItem('aether-theme') || localStorage.getItem('ai-chat-lite-theme') || 'dark' };
  const osTheme=matchMedia('(prefers-color-scheme: dark)');
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  const compactLayout=matchMedia('(max-width: 850px)');
  let mobileViewportFrame=0,mobileViewportHeight,mobileAdjustedHeight;
  function scheduleMobileViewport(){
    if(mobileViewportFrame)return;
    mobileViewportFrame=requestAnimationFrame(()=>{
      mobileViewportFrame=0;
      const visual=window.visualViewport;
      const adjusted=compactLayout.matches?compactViewport(innerHeight,visual):null;
      const usable=compactLayout.matches?(adjusted??innerHeight):null;
      if(usable===mobileViewportHeight&&adjusted===mobileAdjustedHeight)return;
      mobileViewportHeight=usable;
      mobileAdjustedHeight=adjusted;
      if(adjusted!==null)document.documentElement.style.setProperty('--dd-visual-height',adjusted+'px');
      else document.documentElement.style.removeProperty('--dd-visual-height');
      document.documentElement.classList.toggle('keyboard-reflow',adjusted!==null);
      document.documentElement.classList.toggle('short-chat-viewport',usable!==null&&usable<490);
      resizeInput();
    });
  }
  let mascotPreferences={visible:true,motion:true,size:'normal',quotes:false};
  try { mascotPreferences={...mascotPreferences,...JSON.parse(localStorage.getItem('dd-mascot')||'{}')}; } catch {}
  let accent=localStorage.getItem('dd-accent')==='blue'?'blue':'lavender';
  const getChat = () => state.chats.find(c => c.id === state.chatId);
  const newId = () => crypto.randomUUID();
  let saveTimer = 0, toastTimer = 0, renderPending = false, historyReady = false;
  let historyWarning = '';
  function removeChatFromView(id) {
    state.chats=state.chats.filter(chat=>chat.id!==id);
    if(state.chatId===id)chooseChat(state.chats[0]?.id||null);
    chatDrafts.delete(id);
    renderChats();
  }
  const historySaving=createChatSaving({
    findChat:id=>state.chats.find(chat=>chat.id===id), operationId:newId,
    async send(body) {
      const response=await fetch('/api/chats',{method:'PATCH',headers:{'Content-Type':'application/json'},body});
      const data=await response.json();
      if(!response.ok) throw Object.assign(Error(data.error||'Ошибка сохранения переписки'),{
        status:response.status,code:data.code,chatId:data.chatId
      });
      return data;
    },
    onRemoved:removeChatFromView
  });
  function toast(s) { const t=$('toast'); t.textContent=s; t.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.add('hidden'),4400); }
  const healthUI=diagnosticsUI({openHistory:()=>openSettings('diagnostics'),copy});
  async function api(path, opts={}) { const r = await fetch(path, opts); const data = await r.json(); if (!r.ok) throw Error(data.error || `HTTP ${r.status}`); return data; }
  const jsonOpts = (method, data) => ({ method, headers: {'Content-Type':'application/json'}, body:JSON.stringify(data) });
  const savedChatId=()=>getChat()?.temporary?null:state.chatId;
  const workspace = workspaceUI({root:$('workspacePanel'),api,jsonOpts,toast,chatId:savedChatId,
    ensureChat:()=>{
      if(getChat()?.temporary){toast('Workspace доступен в обычном чате.');return null;}
      createChat();return state.chatId;
    },esc,highlight:highlightCode,onChange:refreshWorkspaceUI});
  const localFolder = localFolderUI({root:$('localFolderPanel'),dialog:$('folderConsent'),
    api,jsonOpts,toast,chatId:savedChatId,ensureChat:()=>{
      if(getChat()?.temporary){toast('Подключение папки доступно в обычном чате.');return null;}
      createChat();return state.chatId;
    },saveChat:()=>persistChats([state.chatId]),onChange:renderOverview});
  const contextWindow=contextWindowUI({root:$('contextMeter'),onChange:renderOverview,read:()=>state.selected&&({...state.selected,
    busy:state.busy,chatId:state.chatId,draft:$('messageInput').value.trim(),searchMode:state.searchMode,
    canReset:(getChat()?.messages.length||0)>(getChat()?.contextStart||0),
    project:workspace.context().projectId,folder:!!localFolder.context(),attachments:state.attachments.map(file=>({
      tokens:/^image\//i.test(file.mime)?512+Math.ceil(file.data.length/2048):
        /\.(?:pdf|docx)$/i.test(file.name)?1024:Math.min(32000,Math.ceil((file.size||file.data.length*.75)/3))
    }))}),preview:(value,signal)=>{
      const options=jsonOpts('POST',value);options.headers['X-Dabi-Context-Window']='1';
      return api('/api/context-window',{...options,signal});
    },openSettings:()=>{
      closePopups();setContext('model');
      const el=$('modelSettingsPanel').querySelector('[name="launchContext"],[name="contextWindow"],[name="taskContext"]');
      const parent=el?.closest('details');if(parent)parent.open=true;
      el?.focus();
    },reset:async()=>{
      const chat=getChat();if(!chat||state.busy)return;
      chat.contextStart=chat.messages.length;
      closePopups(true);
      try {await saveNow(chat.id);toast(historyWarning||chat.temporary?'Контекст сеанса сброшен.':'Контекст сброшен. Сообщения сохранены в истории.');} catch {}
    }});
  async function persistChats(ids) {
    try {if(!historyWarning)await historySaving.save(ids);contextWindow.schedule();}
    catch(error) {toast(error.message);throw error;}
  }
  function saveNow(id) {
    if(!historyWarning&&!state.chats.find(chat=>chat.id===id)?.temporary)historySaving.mark(id);
    return persistChats([id]);
  }
  function queueSave(id) {
    if(historyWarning||state.chats.find(chat=>chat.id===id)?.temporary)return;
    historySaving.mark(id);
    clearTimeout(saveTimer);
    saveTimer=setTimeout(()=>void persistChats().catch(()=>{}),620);
  }
  function currentModel() { return state.selected?.model || ''; }
  function updateTheme() {
    if (!['system','dark','light'].includes(state.theme)) state.theme='dark';
    const theme=state.theme==='system'?(osTheme.matches?'dark':'light'):state.theme;
    document.documentElement.dataset.theme=theme;
    document.documentElement.dataset.accent=accent;
    localStorage.setItem('aether-theme',state.theme);
    $('themeButton').querySelector('[data-icon]').innerHTML=icon(theme==='dark'?'sun':'moon');
    $('themeText').textContent=theme==='dark'?'Светлая тема':'Тёмная тема';
    $('themePreference').value=state.theme;
    $('accentPreference').value=accent;
  }
  function updateMascot() {
    document.documentElement.dataset.mascotSize=['small','normal','large'].includes(mascotPreferences.size)?mascotPreferences.size:'normal';
    configureMascot(mascotPreferences);
    $('mascotVisible').checked=mascotPreferences.visible;
    $('mascotMotion').checked=mascotPreferences.motion;
    $('mascotSize').value=mascotPreferences.size;
    $('mascotQuotes').checked=mascotPreferences.quotes;
  }
  function updateSidebar() {
    const collapsed=localStorage.getItem('aether-sidebar-collapsed')==='true';
    const hidden=localStorage.getItem('dd-sidebar-hidden')==='true'&&!compactLayout.matches;
    $('sidebar').classList.toggle('collapsed',collapsed&&!compactLayout.matches);
    $('sidebar').classList.toggle('sidebar-off',hidden);
    $('toggleSidebar').setAttribute('aria-expanded',String(!collapsed));
    $('app').classList.toggle('sidebar-off',hidden);
    updateContextInert();
  }
  function toggleSidebar() { localStorage.setItem('aether-sidebar-collapsed', String(!$('sidebar').classList.contains('collapsed'))); updateSidebar(); }
  function closeMobile() {
    if (!$('sidebar').classList.contains('mobile-open')) return;
    $('sidebar').classList.remove('mobile-open'); $('mobileShade').classList.remove('visible');
    updateContextInert();
    $('openMobile').setAttribute('aria-expanded', 'false');
    if ($('sidebar').contains(document.activeElement)) $('openMobile').focus();
  }
  function openMobile() {
    if (!compactLayout.matches) {
      localStorage.setItem('dd-sidebar-hidden','false');
      updateSidebar();
      $('toggleSidebar').focus();
      return;
    }
    if (contextMode) setContext('',{restoreFocus:false});
    $('sidebar').classList.add('mobile-open'); $('mobileShade').classList.add('visible');
    updateContextInert();
    $('openMobile').setAttribute('aria-expanded', 'true');
    $('closeMobile').focus();
  }
  const popupTriggers = { modelPopup:'modelTrigger', composerPopup:'composerTrigger' , thinkingPopup:'thinkingTrigger',contextMeterPanel:'contextMeterButton'};
  function closePopups(restoreFocus=false) {
    for (const [panel, trigger] of Object.entries(popupTriggers)) {
      if ($(panel).classList.contains('hidden')) continue;
      $(panel).classList.add('hidden');
      $(trigger).setAttribute('aria-expanded', 'false');
      if (restoreFocus) $(trigger).focus();
    }
  }
  function togglePopup(id) {
    const open = $(id).classList.contains('hidden');
    closePopups();
    if (!open) return;
    $(id).classList.remove('hidden');
    $(popupTriggers[id]).setAttribute('aria-expanded', 'true');
    if (id === 'modelPopup') {
      $('modelFilter').value = '';
      renderModelOptions(true);
      $('modelFilter').focus();
    }
  
    if (id==='thinkingPopup') {
      renderQuickReasoning();
      ($('thinkingOptions').querySelector('input:checked')||$('thinkingOptions').querySelector('button'))?.focus();
    }
  }
  const chatDrafts = new Map();
  let selectedImageSource='';
  function saveDraft() {
    chatDrafts.set(state.chatId, { text:$('messageInput').value, attachments:state.attachments });
  }
  function createChat(temporary=false) {
    if (!historyReady) {toast('Дождитесь загрузки истории.');return;}
    if (state.busy) { toast('Дождитесь завершения ответа или остановите генерацию.'); return; }
    const c = {id:newId(),title:temporary?'Временный чат':'Новый чат',messages:[],createdAt:Date.now(),updatedAt:Date.now(),selection:state.selected,searchMode:'auto',modelReasoning:!state.chatId?pendingReasoning:undefined,
      ...(temporary?{temporary:true}:{})};
    state.chats.unshift(c);
    chooseChat(c.id);
    queueSave(c.id);
    $('messageInput').focus();
    if(temporary)toast('Временный чат хранится в этой вкладке до её закрытия или обновления.');
  
    pendingReasoning={};
  }
  function chooseChat(id) {
    if (state.busy) { toast('Сначала остановите текущий ответ.'); return; }
    saveDraft();
    state.chatId = id;
    selectedImageSource='';
    workResponseId=null;
    const c = getChat(), draft = chatDrafts.get(id);
    state.attachments = draft?.attachments || [];
    $('messageInput').value = draft?.text || '';
    state.searchMode = displayMode(c?.searchMode);
    if (validSelection(c?.selection)) state.selected = c.selection;
    closePopups();
    renderEverything();
    closeMobile();
    workspace.chatChanged();
    localFolder.chatChanged();
    void loadModes();
    void refreshTask(c);
  }
  const chatDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  function chatGroup(value) {
    const today=new Date();
    today.setHours(0,0,0,0);
    if (value>=today.getTime()) return 'Сегодня';
    today.setDate(today.getDate()-1);
    if (value>=today.getTime()) return 'Вчера';
    today.setDate(today.getDate()-6);
    return value>=today.getTime()?'За неделю':'Ранее';
  }
  function renderChats() {
    const list=$('chatList');list.replaceChildren();
    const activeChat=getChat(), title=activeChat?.title||'Новый диалог';
    $('activeChatTitle').textContent=activeChat?.temporary?'Временный чат':title==='Новый чат'?'Новый диалог':title;
    $('activeChatTitle').title=title;
    const ordered=[...state.chats].sort((a,b)=>Number(!!b.temporary)-Number(!!a.temporary)||(b.updatedAt||0)-(a.updatedAt||0));
    if(!ordered.length){list.innerHTML='<div class="chat-empty">Здесь появятся ваши разговоры.</div>';return;}
    let lastGroup;
    for(const c of ordered){const row=document.createElement('div');row.className='chat-item'+(c.id===state.chatId?' active':'');
      const group=c.temporary?'В этой вкладке':chatGroup(c.updatedAt||c.createdAt);
      if (group!==lastGroup) {
        const caption=document.createElement('div');
        caption.className='chat-group';
        caption.textContent=group;
        list.append(caption);
        lastGroup=group;
      }
      const button=document.createElement('button');button.className='chat-name';button.textContent=c.title||'Новый чат';button.title=c.title;button.onclick=()=>chooseChat(c.id);
      if (c.id===state.chatId) button.setAttribute('aria-current','true');
      const more=document.createElement('button');more.className='chat-more';more.innerHTML=icon('ellipsis');more.title='Действия с диалогом';
      more.setAttribute('aria-label','Действия: '+(c.title||'Новый чат'));
      const menu=document.createElement('div');menu.className='chat-menu';menu.popover='auto';
      menu.innerHTML='<button type="button">'+icon('edit')+'Переименовать</button><button type="button" class="danger-action">'+icon('trash')+'Удалить</button>';
      more.popoverTargetElement=menu;
      more.onclick=event=>{
        if(state.busy){event.preventDefault();toast('Остановите генерацию перед изменением истории.');return;}
        const bounds=more.getBoundingClientRect();
        menu.style.inset=Math.min(bounds.bottom+5,innerHeight-104)+'px auto auto '+Math.min(bounds.right-155,innerWidth-174)+'px';
      };
      menu.firstElementChild.onclick=()=>{
        menu.hidePopover();
        if (state.busy) return;
        $('renameChatForm').dataset.id=c.id;
        $('renameChatInput').value=c.title;
        $('renameChatModal').showModal();
        $('renameChatInput').select();
      };
      menu.lastElementChild.onclick=()=>{
        menu.hidePopover();
        if(state.busy){toast('Остановите генерацию перед изменением истории.');return;}
        if(!historySaving.isDeleting(c.id)&&!confirm(`Удалить чат «${c.title}»?`)) return;
        if(historyWarning||c.temporary){removeChatFromView(c.id);return;}
        historySaving.mark(c.id,true);
        void persistChats([c.id]).catch(()=>{});
      };
      row.append(button,more,menu);list.append(row);
    }
  }
  const sameModel = (a,b) => !!a && !!b && a.kind===b.kind && a.providerId===b.providerId && a.model===b.model;
  const validSelection = selection => selection?.model && (selection.kind==='ollama' ||
    state.config?.providers.some(provider => provider.id===selection.providerId) ||
    state.config?.localModels?.some(model=>model.id===selection.providerId&&(model.model||model.id)===selection.model));
  const identity = model => JSON.stringify([model.kind,model.providerId||'',model.model]);
  let memoryKey='', memoryState=null, memoryPending=null, memoryRequest=0;
  function memorySelection() {
    const selection=state.selected;
    if(!selection)return null;
    if(state.config?.localModels?.some(model=>model.id===selection.model&&model.id===selection.providerId))return selection;
    if(selection.kind==='ollama') {
      try {
        const {protocol,hostname}=new URL(state.config?.ollamaUrl);
        if(protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(hostname))return selection;
      } catch {}
    }
    return null;
  }
  const memoryLabels={unloaded:'Загрузить',loaded:'Выгрузить',loading:'Загрузка…',unloading:'Выгрузка…',
    busy:'Занята',external:'Внешняя',offline:'Нет связи',checking:'Проверка…'};
  function renderModelMemory() {
    const button=$('modelMemoryButton'), selection=memorySelection();
    const current=selection&&identity(selection)===memoryKey?memoryState:null;
    const pending=selection&&memoryPending?.key===identity(selection)?memoryPending.stage:null;
    const status=pending||current?.state||'checking', label=memoryLabels[status];
    button.hidden=!selection;
    button.disabled=!selection||state.busy||!!memoryPending||!['unloaded','loaded'].includes(status);
    button.dataset.state=status;
    const detail=current?.message||(['unloaded','loaded'].includes(status)?label+' модель':label);
    button.title=detail;
    button.setAttribute('aria-label',detail);
    if($('modelMemoryLabel').textContent!==label)$('modelMemoryLabel').textContent=label;
  }
  function modelMemoryRequest(action,{kind,providerId,model},load) {
    const options=jsonOpts('POST',{action,kind,providerId,model,load});
    options.headers['X-Dabi-Local-Manager']='1';
    return api('/api/local-models',options);
  }
  async function refreshModelMemory() {
    const selection=memorySelection(), key=selection?identity(selection):'';
    if(key!==memoryKey){memoryKey=key;memoryState=null;}
    const request=++memoryRequest;
    renderModelMemory();
    if(!selection||memoryPending)return;
    try {
      const result=await modelMemoryRequest('model-memory-state',selection);
      if(request===memoryRequest)memoryState=result;
    } catch(error) {
      if(request===memoryRequest)memoryState={state:'offline',message:error.message};
    }
    renderModelMemory();
  }
  async function changeModelMemory() {
    const selection=memorySelection(), current=memoryState?.state;
    if(!selection||memoryKey!==identity(selection)||state.busy||memoryPending||!['unloaded','loaded'].includes(current))return;
    const load=current==='unloaded', key=identity(selection);
    memoryPending={key,stage:load?'loading':'unloading'};
    ++memoryRequest;
    renderModelMemory();
    try {
      const result=await modelMemoryRequest('model-memory',selection,load);
      if(result.state!==(load?'loaded':'unloaded'))throw Error(result.message||'Сервер ещё не подтвердил состояние модели.');
      toast(load?'Модель загружена.':'Модель выгружена.');
      if(sameModel(selection,state.selected))void loadModes();
    } catch(error){toast(error.message);}
    finally {
      memoryPending=null;
      await refreshModelMemory();
      contextWindow.schedule({runtime:true});
    }
  }
  const providerLabel = provider => provider?.adapter==='llamacpp' && provider.name.toLowerCase()!=='llama.cpp'
    ? 'llama.cpp · '+provider.name : provider?.name;
  const capabilityLabels = { text:'Текст',imageInput:'Приём изображений',imageOutput:'Генерация изображений',
    audioInput:'Вход аудио',audioOutput:'Выход аудио',videoInput:'Вход видео',videoOutput:'Выход видео',tools:'Инструменты',reasoning:'Reasoning' };
  const catalogOpen = new Map(), catalogPages = new Map();
  const MODEL_PAGE = 24;
  let infoRevision = 0;
  function modelMatches(entry, filter) {
    return [entry.model,entry.record.name,entry.developer,entry.connection].some(value=>value?.toLowerCase().includes(filter));
  }
  function developerFor(entry) {
    const namespace = entry.model.includes('/') ? entry.model.split('/')[0] : '';
    const family = entry.record.family;
    const localDeveloper = family && (/^qwen/i.test(family)?'Qwen':/^lfm/i.test(family)?'Liquid AI':'');
    const knownNames = {openai:'OpenAI',anthropic:'Anthropic',google:'Google',bytedance:'ByteDance',deepseek:'DeepSeek'};
    const name = entry.record.developer || namespace || localDeveloper || family || 'Другие';
    return Object.hasOwn(knownNames,name.toLowerCase())?knownNames[name.toLowerCase()]:name;
  }
  function renderModels() {
    const models = [];
    for (const raw of state.ollamaModels || []) {
      const record = typeof raw==='string'?{id:raw}:raw;
      models.push({kind:'ollama',model:record.id,record,connection:'Ollama'});
    }
    for (const provider of state.config?.providers || []) {
      const records = new Map((provider.catalog || []).map(record=>[record.id,record]));
      for (const id of provider.models || []) if (!records.has(id)) records.set(id,{id});
      for (const [id,record] of records) models.push({kind:'api',model:id,providerId:provider.id,record,connection:providerLabel(provider)});
    }
    for (const model of state.config?.localModels||[]) {
      const id=model.model||model.id;
      models.push({kind:'api',model:id,providerId:model.id,record:{id,name:model.name},
        connection:model.provider,managed:!model.external});
    }
    for (const entry of models) entry.developer = developerFor(entry);
    state.models = models.sort((a,b) => Number(b.kind==='ollama')-Number(a.kind==='ollama') ||
      a.connection.localeCompare(b.connection) || a.developer.localeCompare(b.developer) ||
      (a.record.name||a.model).localeCompare(b.record.name||b.model));
    if (!validSelection(state.selected)) {
      let saved;
      try { saved=JSON.parse(localStorage.getItem(selectionKey)||'null'); } catch {}
      state.selected=validSelection(saved)?saved:state.models.find(entry=>entry.record.capabilities?.text!==false)||null;
    }
    if (state.selected && !state.models.some(entry=>sameModel(entry,state.selected))) {
      const p=state.config?.providers.find(provider=>provider.id===state.selected.providerId);
      const entry = {...state.selected,record:{id:state.selected.model},connection:providerLabel(p)||'Ollama'};
      state.models.push({...entry,developer:developerFor(entry)});
    }
    const chosen = state.models.find(entry=>sameModel(entry,state.selected));
    $('currentModelLabel').textContent=chosen?.record.name||currentModel()||'Выбрать модель';
    $('modelTrigger').title=chosen ? chosen.connection + ' · ' + currentModel() : 'Выбор модели';
    $('modelSettingsTab').disabled = !state.selected;
    $('modelProfileManage').hidden = !state.selected;
    void refreshModelMemory();
    if (!$('modelPopup').classList.contains('hidden')) renderModelOptions();
    if ($('settingsModal').open && !document.querySelector('[data-pane="presets"]').classList.contains('hidden')) renderPresetCatalog();
    renderOverview();
  }
  function renderModelOptions(reset=false) {
    const root=$('modelOptions'), filter=$('modelFilter').value.trim().toLowerCase();
    const top=reset?0:root.scrollTop;
    root.replaceChildren();
    const groups = new Map();
    if (!filter) groups.set('ollama', {label:'Ollama', entries:[]});
    if (!filter) for (const provider of state.config?.providers||[]) {
      if (provider.adapter==='llamacpp') groups.set(provider.id,{label:providerLabel(provider),entries:[]});
    }
    for (const entry of state.models.filter(entry=>modelMatches(entry,filter))) {
      const key = entry.managed?'managed:'+entry.connection:entry.providerId||entry.kind;
      if (!groups.has(key)) groups.set(key,{label:entry.connection,entries:[]});
      groups.get(key).entries.push(entry);
    }
    for (const [key,{label,entries}] of groups) {
      const section = catalogGroup(root, key, label, entries.length, key==='ollama'||groups.size<3, filter);
      if (!section) continue;
      const status=state.catalogStatus.get(key);
      if (!entries.length || status?.offline) {
        const note = document.createElement('p');
        note.className = 'chat-empty';
        note.textContent = key==='ollama' ? state.ollamaMessage || 'Проверяем подключение…' :
          status?.text || 'Проверяем подключение…';
        section.append(note);
      }
      const developers = new Map();
      for (const entry of entries) {
        if (!developers.has(entry.developer)) developers.set(entry.developer,[]);
        developers.get(entry.developer).push(entry);
      }
      for (const [developer,models] of developers) {
        const id = JSON.stringify([key,developer]);
        const list = catalogGroup(section,id,developer,models.length,developers.size<4||models.some(entry=>sameModel(entry,state.selected)),filter);
        if (!list) continue;
        const pageKey = JSON.stringify([id,filter]);
        let limit = catalogPages.get(pageKey)||MODEL_PAGE;
        for (const entry of models.slice(0,limit)) list.append(modelChoice(entry));
        if (models.length>limit) {
          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'model-more';
          more.textContent = 'Показать ещё · '+(models.length-limit);
          more.onclick = () => {
            const first = more.previousElementSibling;
            for (const entry of models.slice(limit,limit+MODEL_PAGE)) more.before(modelChoice(entry));
            limit += MODEL_PAGE;
            catalogPages.set(pageKey,limit);
            more.textContent = 'Показать ещё · '+(models.length-limit);
            if (models.length<=limit) more.remove();
            first?.nextElementSibling?.focus({preventScroll:true});
          };
          list.append(more);
        }
      }
    }
    if (!groups.size) root.textContent = 'Модели не найдены.';
    root.scrollTop=top;
  }
  function catalogGroup(parent, key, name, count, openByDefault, filter) {
    const stateKey = filter ? JSON.stringify([key,filter]) : key;
    const open = catalogOpen.get(stateKey) ?? (!!filter||openByDefault);
    const group = document.createElement('section'), button = document.createElement('button');
    group.className = 'catalog-group';
    button.type = 'button';
    button.className = 'catalog-toggle';
    button.setAttribute('aria-expanded',String(open));
    button.innerHTML = `${icon(open?'chevron-down':'chevron-right')}<span>${esc(name)}</span><small>${count}</small>`;
    button.onclick = () => {
      catalogOpen.set(stateKey,!open);
      const buttons = Array.from($('modelOptions').querySelectorAll('.catalog-toggle'));
      const index = buttons.indexOf(button);
      renderModelOptions();
      $('modelOptions').querySelectorAll('.catalog-toggle')[index]?.focus({preventScroll:true});
    };
    group.append(button);
    parent.append(group);
    if (open) return group;
  }
  function modelChoice(entry) {
    const button = document.createElement('button');
    const selected = sameModel(entry,state.selected);
    const detected = entry.kind==='ollama' && typeof entry.record.loaded==='boolean';
    const note = entry.record.capabilities?.text===false?'Отдельный API':
      detected ? (entry.record.loaded?'В памяти':'Установлена') : '';
    button.type = 'button';
    button.className = 'model-choice';
    button.setAttribute('aria-pressed',String(selected));
    button.title = entry.model;
    button.innerHTML = `<span class="model-choice-main">${esc(entry.record.name||entry.model)}</span>${note?`<small>${note}</small>`:''}${selected?`<span class="active-check">${icon('check')}</span>`:''}`;
    button.onclick = () => void selectModel(entry);
    return button;
  }
  function modelInformation(info) {
    const labels=Object.entries(capabilityLabels).map(([key,label])=>{
      const value=info.capabilities?.[key];
      const mark=value===true?'да':value===false?'нет':'неизвестно';
      return `<span title="${label} · ${mark}">${label} <b>${value===true?'✓':value===false?'—':'?'}</b></span>`;
    }).join('');
    const context=info.contextWindow ? new Intl.NumberFormat('ru-RU').format(info.contextWindow)+' токенов' : 'неизвестен';
    const reasoning=info.reasoning||{};
    return `<details class="model-information"><summary>Возможности модели</summary>
      <div class="capabilities-grid">${labels}</div>
      <p>Контекст модели · ${context}</p>
      ${info.runtimeContext?'<p>Контекст сервера · '+new Intl.NumberFormat('ru-RU').format(info.runtimeContext)+' токенов</p>':''}
      <p>Текст рассуждений · ${reasoning.visible===true?'может возвращаться':reasoning.visible===false?'закрыт провайдером':'зависит от ответа API'}</p>
      </details>`;
  }
  async function refreshOllama(show=false) {
    try {
      const r=await api('/api/models?kind=ollama');
      state.ollamaModels=r.models||[];
      state.ollamaMessage=state.ollamaModels.length?'':'Нет установленных моделей.';
      $('ollamaStatus').textContent=`Моделей · ${state.ollamaModels.length}`;
    } catch(error) {
      state.ollamaMessage='Не удалось подключиться к Ollama.';
      state.ollamaModels=(state.ollamaModels||[]).map(({loaded,...model})=>model);
      $('ollamaStatus').textContent='Нет соединения: '+error.message;
      if (show)toast(error.message);
    }
    renderModels();
  }
  async function refreshApiModels(providerId, checkOnly=false) {
    if (state.catalogStatus.get(providerId)?.busy) return;
    const connection=state.config.providers.find(item=>item.id===providerId);
    if (!connection) return;
    const llama=connection.adapter==='llamacpp';
    const route='/api/providers/'+encodeURIComponent(providerId);
    const pending={busy:true,text:checkOnly?'Проверяем подключение…':'Обновляем каталог…'};
    state.catalogStatus.set(providerId,pending);
    renderProviders();
    try {
      let count;
      if (checkOnly) count=(await api(route+'/check')).count;
      else {
        const updated=await api(route+'/catalog',{method:'PUT'});
        const saved=updated.providers.find(item=>item.id===providerId);
        const current=state.config.providers.find(item=>item.id===providerId);
        if (current!==connection || !saved) return;
        Object.assign(current,{catalog:saved.catalog,catalogUpdatedAt:saved.catalogUpdatedAt});
        count=saved.catalog.length;
        if(state.selected?.providerId===providerId)void loadModes();
      }
      if (state.config.providers.find(item=>item.id===providerId)===connection) {
        state.catalogStatus.set(providerId,{text:(llama?'Подключено · моделей ':'Получено моделей · ')+count});
      }
    } catch(error) {
      if (state.config.providers.find(item=>item.id===providerId)===connection) {
        state.catalogStatus.set(providerId,{offline:llama,text:(llama?'Сервер недоступен. ':'Не удалось обновить каталог. ')+error.message});
      }
    } finally {
      if (state.catalogStatus.get(providerId)===pending) state.catalogStatus.delete(providerId);
      renderProviders();
      renderModels();
    }
  }
  async function selectModel(sel) {
    const {kind,model,providerId}=sel;
    state.selected={kind,model,...(providerId?{providerId}:{})};
    localStorage.setItem(selectionKey,JSON.stringify(state.selected));
    const chat=getChat();
    if(chat){chat.selection=state.selected;queueSave(chat.id);}
    closePopups();renderModels();$('modelTrigger').focus();
    await loadModes();
  }
  async function loadModes() {
    const revision=++infoRevision, sel=state.selected;
    state.modelInfo=null;
    renderCurrentSettings();contextWindow.schedule({runtime:true});
    if(!sel)return;
    try {
      const info=await getModelInfo(sel);
      if(revision!==infoRevision || !sameModel(state.selected,sel))return;
      state.modelInfo=info;
      const key=identity(sel), values=chatReasoning(), saved=values[key];
      if (saved && info.reasoning?.supported!==null && !validReasoningChoice(saved,info.reasoning)) {
        delete values[key];
        const chat=getChat();
        if (chat) queueSave(chat.id);
        toast('Сохранённый режим мышления недоступен. Действуют настройки модели.');
      } else if (!saved && info.reasoning?.supported!==null &&
          !validReasoningChoice(cleanReasoningChoice(modelProfile(sel).active),info.reasoning)) {
        toast('Режим из пресета недоступен. Проверьте настройки модели.');
      }
    } catch (error) {
      if(revision!==infoRevision)return;
      state.modelInfo={error:error.message};
    }
    renderCurrentSettings();contextWindow.schedule({runtime:true});
  }
  async function getModelInfo(sel) {
    const params = new URLSearchParams({kind:sel.kind,model:sel.model,...(sel.providerId?{id:sel.providerId}:{})});
    return api('/api/model-info?'+params);
  }
  const modelDrafts = new Map(), profilesInFlight = new Set();
  let presetTarget = '', presetRevision = 0;
  function modelProfile(sel) {
    const key = identity(sel);
    return state.config?.modelSettings?.[key] || {
      active:{reasoningMode:localStorage.getItem('aether-effort:'+key)||'auto'},presets:[],activePreset:null
    };
  }
  const informationModes=new Set(['info','workspace','folder','model']);
  const contextViews={work:'workPanel',info:'overviewPanel',workspace:'workspacePanel',folder:'localFolderPanel',
    model:'modelSettingsPanel',artifact:'workspacePanel'};
  const priorContext=localStorage.getItem('dabi-context-mode');
  const lastContext=localStorage.getItem('dd-context-view')||priorContext;
  let contextMode='', contextView=Object.hasOwn(contextViews,lastContext)?lastContext:'info';
  let contextRail=false, contextFocus, workResponseId=null, workPickerChat, workChoices=[];
  let overviewTools=[];
  function updateContextInert() {
    const overlay=!!contextMode&&compactLayout.matches;
    const sidebar=$('sidebar');
    const navigation=sidebar.classList.contains('mobile-open');
    $('app').classList.toggle('context-overlay',overlay);
    $('contextShade').hidden=!overlay;
    $('mainArea').inert=overlay||navigation;
    sidebar.inert=overlay||sidebar.classList.contains('sidebar-off')||compactLayout.matches&&!navigation;
    $('contextPanel').inert=navigation;
  }
  function setContext(mode,{rail=false,restoreFocus=true}={}) {
    const previous=contextMode;
    if (mode && !$('contextPanel').contains(document.activeElement) && document.activeElement!==document.body) {
      contextFocus=document.activeElement;
    }
    contextMode=mode;
    contextRail=rail&&!compactLayout.matches;
    if (mode) {
      contextView=mode;
      localStorage.setItem('dd-context-view',mode);
    }
    localStorage.setItem('dd-context-layout',mode?'open':contextRail?'rail':'hidden');
    localStorage.setItem('dabi-context-mode',mode);
    closePopups();
    closeMobile();
    const panel=$('contextPanel');
    panel.classList.toggle('hidden',!mode&&!contextRail);
    panel.classList.toggle('context-collapsed',contextRail);
    for (const id of new Set(Object.values(contextViews))) $(id).classList.toggle('hidden',contextViews[mode]!==id);
    const information=informationModes.has(mode);
    $('contextSubtabs').classList.toggle('hidden',!information);
    $('contextHeading').textContent=mode==='work'?'Ход работы ИИ':mode==='artifact'?'Артефакты':'Информация';
    $('contextCollapse').setAttribute('aria-label',contextRail?'Развернуть правую панель':'Свернуть правую панель');
    $('contextCollapse').title=$('contextCollapse').getAttribute('aria-label');
    for (const [id,active] of [['modelSettingsTab',mode==='model'],['workspaceTab',mode==='workspace'],
      ['localFolderTab',mode==='folder'],['overviewTab',mode==='info'],['workTab',mode==='work'],['infoTab',information],
      ['artifactTab',mode==='artifact']]) $(id).setAttribute('aria-pressed',String(active));
    for (const [id,active] of [['workspaceButton',mode==='workspace'||mode==='folder'],['workButton',mode==='work'],
      ['infoButton',!!mode||contextRail]]) $(id).setAttribute('aria-expanded',String(active));
    updateContextInert();
    const workspaceMode=value=>value==='workspace'||value==='artifact';
    if (previous!==mode && (workspaceMode(previous)||workspaceMode(mode))) workspace.show(workspaceMode(mode),{preview:mode==='artifact'});
    if (previous!==mode) localFolder.show(mode==='folder');
    if (mode==='model') renderCurrentSettings();
    if (mode==='info'&&previous!==mode) {
      void extensionApi().then(({tools})=>{overviewTools=Array.isArray(tools)?tools:[];renderOverview();}).catch(()=>{});
    }
    renderWorkPanel(true);
    renderOverview();
    if (!restoreFocus) return;
    if (mode && (compactLayout.matches||!previous)) $('contextClose').focus();
    else if (contextRail) $('contextCollapse').focus();
    else if (!mode) {
      const target=contextFocus?.isConnected&&contextFocus.getClientRects().length?contextFocus:$('infoButton');
      target.focus();
    }
  }
  function refreshWorkspaceUI() {
    const {hasPreview,ready}=workspace.summary();
    $('artifactTab').hidden=!hasPreview;
    if (ready&&!hasPreview&&contextMode==='artifact') setContext('info',{restoreFocus:false});
    renderOverview();
  }
  function renderOverview() {
    if (contextMode!=='info') return;
    const model=state.models.find(entry=>sameModel(entry,state.selected));
    const provider=state.config?.providers?.find(item=>item.id===state.selected?.providerId);
    const local=state.config?.localModels?.find(item=>item.id===state.selected?.providerId);
    const folder=localFolder.summary(), project=workspace.summary();
    const rowset=(id,rows)=>{
      const node=$(id);
      const markup=rows.map(([label,value])=>'<dt>'+esc(label)+'</dt><dd>'+esc(value??'—')+'</dd>').join('');
      if (node.lastMarkup===markup) return;
      node.lastMarkup=markup;
      node.innerHTML=node.localName==='dl'?markup:'<dl>'+markup+'</dl>';
    };
    rowset('infoModel',[['Модель',state.modelInfo?.name||model?.record.name||currentModel()||'Не выбрана'],
      ['Провайдер',model?.connection],['Движок',local?.engineLabel||local?.provider||provider?.adapter||(state.selected?.kind==='ollama'?'Ollama':null)]]);
    rowset('infoWorkspace',[['Проект',project.name||'Не подключён'],['Локальная папка',folder?.name||'Не подключена'],
      ['Разрешение',folder?.allowed?({full:'Полный доступ',confirm:'С подтверждением'}[folder.coding]||'Чтение включено'):folder?.connected?'Доступ ИИ выключен':'—']]);
    const scopes={models:currentModel(),chat:state.chatId,project:workspace.context().projectId};
    const configured=overviewTools.filter(tool=>tool.enabled&&tool.permission!=='deny'&&
      (tool.type==='builtin'||tool.scope.kind==='all'||tool.scope.values?.includes(scopes[tool.scope.kind])));
    rowset('infoTools',[['Веб-поиск',$('webSwitch').getAttribute('aria-pressed')==='true'?'Включён':'Выключен'],
      ['Workspace',project.name?'Проект доступен':'По запросу'],['Локальная папка',folder?.allowed?'Доступна':'Нет доступа'],
      ...(configured.length?[['Включены в каталоге',configured.map(tool=>tool.title).join(', ')]]:[])]);
    const context=contextWindow.snapshot();
    const compaction={needed:'Может потребоваться',summarized:'Применено суммирование',trimmed:'Сокращена история',
      compacted:'Сокращены результаты',blocked:'Достигнут предел',none:'Не применялось'};
    const token=value=>Number.isFinite(value)?statsNumber.format(value):null;
    rowset('infoContext',context?[['Рабочее окно',token(context.window)],['Вход текущего окна',token(context.input)],
      ['Свободно после резерва',token(context.free)],['Вход за завершённые вызовы',token(context.cumulativeInput)],
      ['Сжатие',compaction[context.compression]],['Операций сжатия',token(context.compressionCount)],
      ['Resource Guard',{normal:'Норма',warning:'Дефицит памяти',critical:'Критический дефицит'}[context.guard?.level]]]:[['Контекст','Нет данных']]);
    const stats=getChat()?.messages.findLast(message=>message.role==='assistant'&&message.generationStats)?.generationStats;
    const totals=stats?summarizeGeneration(stats):null;
    rowset('infoStats',stats?[['Модель',stats.modelName||stats.modelId],['Состояние',generationStatusLabel(stats)],
      ['Длительность',stats.totalMs==null?null:clockText(stats.totalMs)],
      ['Входные токены · всего',token(totals.tokens.input.value)],['Выходные токены · всего',token(totals.tokens.output.value)],
      ['Скорость генерации',totals.generation.value==null?null:token(totals.generation.value)+' ток/с']]:[['Статистика','Нет данных']]);
  }
  function renderWorkPanel(refresh=false) {
    if (contextMode!=='work') return;
    const chat=getChat(), select=$('workResponse');
    if (refresh||workPickerChat!==chat) {
      workPickerChat=chat;
      workChoices=[];
      let question='';
      for (const message of chat?.messages||[]) {
        if (message.role==='user') question=message.content||message.attachments?.[0]?.name||'Сообщение';
        else if (hasActivity(message)||message.id===state.streamingId) {
          const label=question.replace(/\s+/gu,' ').slice(0,56)||'Ответ';
          const date=message.time?new Date(message.time):null;
          workChoices.push({message,label:(date&&Number.isFinite(date.getTime())?chatDate.format(date)+' · ':'')+label});
        }
      }
      const key=workChoices.map(({message,label})=>message.id+':'+label).join('\n');
      if (select.choiceKey!==key) {
        select.choiceKey=key;
        select.replaceChildren(...workChoices.slice().reverse().map(({message,label})=>new Option(label,message.id)));
      }
    }
    const entry=workChoices.find(({message})=>message.id===workResponseId)||workChoices.at(-1);
    $('workResponseField').hidden=!entry;
    $('workEmpty').hidden=!!entry;
    $('workDetail').hidden=!entry;
    if (!entry) return;
    select.value=entry.message.id;
    timelineView($('workDetail'),entry.message,state.busy&&entry.message.id===state.streamingId,esc);
  }
    let pendingReasoning={};
  const chatReasoning=()=>getChat()?.modelReasoning||(getChat()?{}:pendingReasoning);
  let chatReasoningExpanded=false;
  function renderQuickReasoning() {
    const sel=state.selected;
    const capability=state.modelInfo?.reasoning;
    const override=sel?chatReasoning()[identity(sel)]:undefined;
    const profile=sel?modelProfile(sel).active:{};
    const controls=sel&&capability?.supported===true;
    const label=$('thinkingLabel');
    $('thinkingAnchor').classList.toggle('hidden',!controls);
    $('thinkingTrigger').disabled=state.busy;
    $('modelTrigger').disabled=state.busy;
    renderModelMemory();
    if (!controls) {
      label.textContent='Мышление';
      if (!$('thinkingPopup').classList.contains('hidden')) closePopups();
      return;
    }
    const invalid=override&&!validReasoningChoice(override,capability);
    label.textContent=reasoningLabel(currentReasoning(override,profile,capability),capability);
    $('thinkingTrigger').title=(invalid?'Прежний режим недоступен. ':'')+'Мышление · '+label.textContent;
    if (!$('thinkingPopup').classList.contains('hidden')) {
      renderReasoningChoices($('thinkingOptions'),{capability,choice:override,profile,disabled:state.busy,
        onChange:choice=>saveChatReasoning(sel,choice,'thinkingPopup')});
    }
  }
  function saveChatReasoning(sel,choice,focusArea) {
    const capability=state.modelInfo?.reasoning;
    if (state.busy || !sameModel(sel,state.selected) || choice&&!validReasoningChoice(choice,capability)) return;
    const active=document.activeElement;
    const focused=active?.dataset.choice, budgetFocused=active?.classList.contains('thinking-budget');
    const key=identity(sel), values={...chatReasoning()}, chat=getChat();
    if (choice) values[key]=choice;
    else delete values[key];
    if (chat) {
      chat.modelReasoning=values;
      void saveNow(chat.id).catch(()=>{});
    } else pendingReasoning=values;
    renderCurrentSettings();
    const root=$(focusArea);
    const match=[...root.querySelectorAll('[data-choice]')].find(input=>input.dataset.choice===focused);
    (match||(budgetFocused&&root.querySelector('.thinking-budget'))||root.querySelector('.thinking-reset')||$('thinkingTrigger')).focus();
  }
  function modelReasoningEditor(root,sel,info) {
    const {reasoning:capability}=info;
    if (root===$('modelSettingsPanel') && sameModel(sel,state.selected)) {
      const details=document.createElement('details');
      details.className='advanced-model model-current-reasoning';
      details.open=chatReasoningExpanded;
      details.ontoggle=()=>{if(details.isConnected)chatReasoningExpanded=details.open;};
      const heading=document.createElement('summary');
      heading.textContent='Мышление в этом чате';
      const choices=document.createElement('div');
      const choice=chatReasoning()[identity(sel)];
      renderReasoningChoices(choices,{capability,choice,profile:modelProfile(sel).active,disabled:state.busy,
        onChange:value=>saveChatReasoning(sel,value,'modelSettingsPanel')});
      const visibility=document.createElement('label');
      visibility.className='field-label';
      const show=document.createElement('input');
      show.type='checkbox';
      show.checked=getChat()?.showReasoning!==false;
      show.disabled=!getChat();
      show.onchange=()=>{
        const chat=getChat();
        if (!chat) return;
        chat.showReasoning=show.checked;
        renderConversation();
        void saveNow(chat.id).catch(()=>{});
      };
      visibility.append(show,' Показывать полученные рассуждения');
      details.append(heading,choices,visibility);
      root.append(details);
    }
    if(!info.managerModel) capabilityEditor(root,{capability,configured:info.reasoningOverride,controls:info.reasoningControls||[],
      onSave:async reasoning=>{
        const updated=await api('/api/model-capabilities',jsonOpts('PUT',{...sel,reasoning}));
        if (sameModel(sel,state.selected)) {state.modelInfo=updated;renderCurrentSettings();}
        if (root!==$('modelSettingsPanel')) renderModelEditor(root,sel,updated);
        toast('Возможности модели сохранены.');
      }});
  }
function renderCurrentSettings() {
    renderQuickReasoning();
    renderOverview();
    if (contextMode!=='model') return;
    renderModelEditor($('modelSettingsPanel'),state.selected,state.modelInfo);
  }
  function renderPresetCatalog() {
    const filter = $('presetModelFilter').value.trim().toLowerCase(), select = $('presetModel');
    const available = state.models.filter(entry=>modelMatches(entry,filter));
    if (!presetTarget && state.selected) presetTarget = identity(state.selected);
    select.replaceChildren();
    if (!available.some(entry=>identity(entry)===presetTarget)) select.add(new Option(available.length?'Выберите модель':'Модели не найдены',''));
    const groups = new Map();
    for (const entry of available) {
      const connection = entry.providerId||entry.kind;
      if (!groups.has(connection)) {
        const group = document.createElement('optgroup');
        group.label = entry.connection;
        groups.set(connection,group);
        select.append(group);
      }
      groups.get(connection).append(new Option(entry.record.name||entry.model,identity(entry)));
    }
    select.value = presetTarget;
    if (select.selectedIndex<0) select.selectedIndex = 0;
    void loadPresetEditor();
  }
  async function loadPresetEditor() {
    const root = $('presetSettingsPanel'), revision = ++presetRevision;
    const target = state.models.find(entry=>identity(entry)===$('presetModel').value);
    root.replaceChildren();
    if (!target) return;
    renderModelEditor(root,target,null);
    try {
      const info = sameModel(target,state.selected)&&state.modelInfo ? state.modelInfo : await getModelInfo(target);
      if (revision===presetRevision) renderModelEditor(root,target,info);
    } catch (error) {
      if (revision===presetRevision) root.textContent = error.message;
    }
  }
  function renderModelEditor(root, sel, info) {
    root.replaceChildren();
    if (!sel) { root.textContent = 'Выберите модель.'; return; }
    const key = identity(sel);
    const title = document.createElement('p');
    title.className = 'model-editor-title';
    title.textContent = state.models.find(entry=>sameModel(entry,sel))?.record.name || sel.model;
    root.append(title);
    if (!info) { root.append('Загружаем параметры…'); return; }
    if (info.error) { root.append(info.error); return; }
    const schema = info.settingsSchema || [], profile = modelProfile(sel);
    modelReasoningEditor(root,sel,info);
    const draft = modelDrafts.get(key) || { values:{...profile.active}, preset:profile.activePreset };
    modelDrafts.set(key,draft);
    root.insertAdjacentHTML('beforeend',modelInformation(info));
    if(info.managerModel) {
      const launch=document.createElement('form');launch.className='model-editor';
      launch.innerHTML='<label class="field-label">Контекст запуска llama-server, токенов <input name="launchContext" type="number" min="512" max="2097152" required></label>'+
        '<p class="field-hint">Для применения потребуется перезапуск сервера. Resource Guard проверит увеличение окна до сохранения.</p>'+
        '<button class="button secondary small" type="submit">Сохранить окно запуска</button>';
      launch.elements.launchContext.value=info.launchContext;
      launch.onsubmit=async event=>{
        event.preventDefault();const submit=launch.querySelector('button');submit.disabled=true;
        try {
          const opts=jsonOpts('POST',{action:'launch-context',id:sel.providerId,context:launch.elements.launchContext.valueAsNumber});
          opts.headers['X-Dabi-Local-Manager']='1';
          await api('/api/local-models',opts);
          toast('Окно сохранено. Новые параметры действуют после перезапуска.');
          if(sameModel(sel,state.selected))await loadModes();
          else if(launch.isConnected)renderModelEditor(root,sel,await getModelInfo(sel));
        } catch(error){toast(error.message);}
        finally {submit.disabled=false;}
      };
      root.append(launch);
    }
    if (!schema.length) return;
    const form = document.createElement('form');
    form.className = 'model-editor';
    const preset = document.createElement('select');
    preset.setAttribute('aria-label','Пресет');
    preset.add(new Option('Пользовательские настройки',''));
    for (const item of profile.presets) preset.add(new Option(item.name,item.id));
    preset.value = draft.preset||'';
    preset.onchange = () => {
      const item = profile.presets.find(item=>item.id===preset.value);
      modelDrafts.set(key,{ values:{...(item?.values||profile.active)},preset:item?.id||null });
      renderModelEditor(root,sel,info);
      root.querySelector('select')?.focus();
    };
    const presetLabel = document.createElement('label');
    presetLabel.className = 'field-label';
    presetLabel.append('Пресет',preset);
    form.append(presetLabel);
    const generation = document.createElement('details');
    generation.className='advanced-model';
    const advancedHeading = document.createElement('summary');
    advancedHeading.textContent='Дополнительные параметры';
    generation.append(advancedHeading);
    const advancedFields = document.createElement('div');
    advancedFields.className='model-fields';
    generation.append(advancedFields);
    function action(label, handler, cls='secondary') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button '+cls;
      button.textContent = label;
      button.onclick = handler;
      button.disabled = profilesInFlight.has(key);
      return button;
    }
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'model-fields';
    function change() {
      const values = {};
      for (const spec of schema) {
        const input = form.elements[spec.key];
        if (input.value!=='') values[spec.key] = input.type==='number' ? input.valueAsNumber : input.value;
      }
      draft.values = values;
      draft.preset = null;
      preset.value = '';
      rename.disabled = remove.disabled = true;
    }
    for (const spec of schema) {
      const label = document.createElement('label');
      label.className = 'field-label'+(spec.maxLength?' model-field-wide':'');
      label.append(spec.label);
      const input = document.createElement(spec.choices?'select':spec.maxLength?'textarea':'input');
      input.name = spec.key;
      if (spec.choices) {
        for (const mode of spec.choices) input.add(new Option(effortLabels[mode]||{enabled:'Включены',disabled:'Отключены'}[mode]||mode,mode));
        input.value = spec.choices.includes(draft.values[spec.key]) ? draft.values[spec.key] : spec.defaultValue;
      } else if (spec.maxLength) {
        input.rows = 4;
        input.maxLength = spec.maxLength;
        input.value = draft.values[spec.key]||'';
      } else {
        input.type = 'number';
        input.min = spec.min;
        input.max = spec.max;
        input.step = spec.step===1?'1':'any';
        input.placeholder = spec.defaultValue == null ? 'По умолчанию' : String(spec.defaultValue);
        input.value = draft.values[spec.key]??'';
      }
      input.oninput = change;
      label.append(input);
      (spec.key==='reasoningMode'?fieldset:advancedFields).append(label);
    }
    const save = async (active,presets,activePreset) => {
      if (profilesInFlight.has(key)) return;
      profilesInFlight.add(key);
      for (const element of form.querySelectorAll('button,input,textarea,select')) element.disabled = true;
      try {
        const result = await api('/api/model-settings',jsonOpts('PUT',{
          kind:sel.kind,model:sel.model,providerId:sel.providerId,active,presets,activePreset
        }));
        state.config.modelSettings ||= {};
        state.config.modelSettings[key] = result;
        modelDrafts.set(key,{values:{...result.active},preset:result.activePreset});
        toast('Параметры сохранены.');
        renderQuickReasoning();
        contextWindow.schedule({runtime:true});
      } catch (error) { toast(error.message); }
      finally {
        profilesInFlight.delete(key);
        if (form.isConnected) renderModelEditor(root,sel,info);
        if (root!==$('modelSettingsPanel') && sameModel(sel,state.selected)) renderCurrentSettings();
      }
    };
    const controls = document.createElement('div');
    controls.className = 'horizontal-actions';
    const apply = action('Применить',()=>{},'primary');
    apply.type = 'submit';
    apply.onclick = null;
    form.onsubmit = event => {
      event.preventDefault();
      void save(draft.values,profile.presets,draft.preset);
    };
    controls.append(apply,action('Отменить правки',()=>{
      modelDrafts.delete(key);
      renderModelEditor(root,sel,info);
    }),action('По умолчанию',()=>{
      modelDrafts.set(key,{values:{},preset:null});
      renderModelEditor(root,sel,info);
    }));
    const presetActions = document.createElement('div');
    presetActions.className = 'horizontal-actions';
    const create = action('Сохранить пресет',()=>{
      if (!form.reportValidity()) return;
      if (profile.presets.length>=30) { toast('Можно сохранить до 30 пресетов на модель.'); return; }
      const name = prompt('Название пресета')?.trim().slice(0,80);
      if (!name) return;
      const id = newId();
      void save(draft.values,[...profile.presets,{id,name,values:draft.values}],id);
    });
    const rename = action('Переименовать',()=>{
      const item = profile.presets.find(item=>item.id===draft.preset);
      const name = item && prompt('Название пресета',item.name)?.trim().slice(0,80);
      if (name) void save(profile.active,profile.presets.map(entry=>entry===item?{...entry,name}:entry),profile.activePreset);
    });
    const remove = action('Удалить пресет',()=>{
      const item = profile.presets.find(item=>item.id===draft.preset);
      if (item && confirm(`Удалить пресет «${item.name}»?`)) {
        void save(profile.active,profile.presets.filter(entry=>entry!==item),profile.activePreset);
      }
    });
    rename.disabled ||= !draft.preset;
    remove.disabled ||= !draft.preset;
    presetActions.append(create,rename,remove);
    form.append(fieldset,generation,controls,presetActions);
    root.append(form);
  }
  // Bundled, offline Markdown renderer with strict handling of raw HTML and URLs.
  const markedApi = window.marked?.marked || window.marked;
  if (!markedApi?.setOptions) throw new Error('Не загрузился локальный Markdown-движок.');
  const renderer = new window.marked.Renderer();
  renderer.html = text => esc(text); // Never execute model-provided HTML.
  renderer.link = (href, title, text) => {
    const url = onlyLink(href);
    return url ? `<a href="${esc(url)}" rel="noopener noreferrer" target="_blank"${title?` title="${esc(title)}"`:''}>${text}</a>` : text;
  };
  renderer.image = (href, title, alt) => {
    const url = onlyImage(href);
    return url ? `<img class="rich-image" src="${esc(url)}" alt="${esc(alt||'Изображение')}" loading="lazy"${title?` title="${esc(title)}"`:''}>` : `<span>[Изображение: ${esc(alt||'недоступно')}]</span>`;
  };
  renderer.table = (header, body) => `<div class="md-table-scroll"><table class="md-table"><thead>${header}</thead>${body?`<tbody>${body}</tbody>`:''}</table></div>`;
  renderer.code = (code, info) => {
    const lang = String(info||'').trim().split(/\s/)[0].toLowerCase();
    const block = decodeResponseBlock(lang,code);
    if (block?.type==='chart') return chartSvg(block.chart);
    if (block?.type==='file') {
      const {filename,content,format}=block;
      const encoded=encodeURIComponent(JSON.stringify(content));
      return `<div class="generated-file"><div class="generated-file-icon">${icon('file')}</div><div><strong>${esc(filename)}</strong><small>${esc(format)} · ${content.length} символов</small></div><button class="download-text-file" data-name="${esc(filename)}" data-content="${esc(encoded)}" title="Скачать файл">${icon('download')} Скачать</button></div>`;
    }
    if (isResponseFileFence(lang)) return '<p class="help">Не удалось подготовить файл. Проверьте формат блока.</p>';
    const highlighted=highlightCode(code,lang);
    return `<div class="code-block"><div class="code-head"><span>${esc(lang||'text')}</span><button class="copy-code" title="Копировать код">${icon('copy')} Копировать</button></div><pre><code>${highlighted}</code></pre></div>`;
  };
  function highlightCode(code,lang) {
    if (code.length>75000||!window.hljs?.getLanguage(lang)) return esc(code);
    try { return window.hljs.highlight(code,{language:lang,ignoreIllegals:true}).value; }
    catch { return esc(code); }
  }
  markedApi.setOptions({renderer,gfm:true,breaks:false,headerIds:false,mangle:false,smartLists:true});
  const folderRenderer = Object.assign(Object.create(renderer),{
    image:(_href,_title,alt)=>esc(alt||'Изображение'),
    link:(_href,_title,text)=>text
  });
  function chartSvg({data,type,title,unit}) {
    const w=560, max=Math.max(0,...data.map(d=>d.value)),min=Math.min(0,...data.map(d=>d.value));
    const format=new Intl.NumberFormat('ru-RU',{maximumSignificantDigits:5,notation:'compact'});
    const valueText=value=>format.format(value)+(unit?' '+unit:'');
    const tooltip=d=>`<title>${esc(d.label+' · '+valueText(d.value))}</title>`;
    let shapes='',labels='';const n=data.length;
    const h=type==='pie'&&n<=8?Math.max(252, n*27+42):260;
    if(type==='pie'){
      const total=data.reduce((a,d)=>a+Math.max(0,d.value),0);if(!total)return null;
      let angle=-Math.PI/2;const cx=145,cy=130,r=92;const palette=['#c7affd','#e3b6a5','#a7b4df','#9cceba','#dfb6cd','#b4d9d9'];
      data.forEach((d,i)=>{const sweep=Math.max(0,d.value)/total*Math.PI*2;if(sweep<=0)return;const x1=cx+r*Math.cos(angle),y1=cy+r*Math.sin(angle),end=angle+sweep,x2=cx+r*Math.cos(end),y2=cy+r*Math.sin(end);
        const color=palette[i%palette.length];
        const path=sweep>=Math.PI*2-1e-6?`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}">${tooltip(d)}</circle>`:`<path d="M${cx} ${cy}L${x1} ${y1} A${r} ${r} 0 ${sweep>Math.PI?1:0} 1 ${x2} ${y2}Z" fill="${color}">${tooltip(d)}</path>`;
        shapes+=path;angle=end;
        if (i<8) labels+=`<rect x="303" y="${25+i*27}" width="11" height="11" rx="3" fill="${color}"/><text x="322" y="${35+i*27}">${esc(d.label.length>22?d.label.slice(0,21)+'…':d.label)} · ${esc(valueText(d.value))}</text>`;});
    } else {
      const span=max-min || 1, baseline=h-48, plotHeight=185, bw=Math.min(40,450/n*.66);
      const zero=baseline+min/span*plotHeight;
      for(let i=0;i<=4;i++){const y=baseline-plotHeight*i/4;shapes+=`<line x1="47" y1="${y}" x2="540" y2="${y}"/>`;labels+=`<text x="39" y="${y+3}" text-anchor="end">${format.format(min+span*i/4)}</text>`;}
      const pts=[];data.forEach((d,i)=>{const x=59+(i+.5)*470/n,y=baseline-(d.value-min)/span*plotHeight;pts.push([x,y]);
        if(type==='bar')shapes+=`<rect class="chart-bar" x="${x-bw/2}" y="${Math.min(y,zero)}" width="${bw}" height="${Math.max(1,Math.abs(zero-y))}" rx="4">${tooltip(d)}</rect>`;
        if(n<=8 && type==='bar')labels+=`<text class="chart-value" x="${x}" y="${d.value<0?y+13:y-7}" text-anchor="middle">${format.format(d.value)}</text>`;
        if(i%Math.max(1,Math.ceil(n/8))===0)labels+=`<text x="${x}" y="${baseline+25}" text-anchor="middle">${esc(d.label.length>10?d.label.slice(0,9)+'…':d.label)}</text>`;
      });
      if(type==='line')shapes+=`<polyline class="chart-line" points="${pts.map(([x,y])=>x+','+y).join(' ')}"/>`+pts.map(([x,y],i)=>`<circle class="chart-dot" cx="${x}" cy="${y}" r="4">${tooltip(data[i])}</circle>`).join('');
    }
    const rows=data.map(d=>`<tr><td>${esc(d.label)}</td><td>${esc(String(d.value))}</td></tr>`).join('');
    return `<figure class="chart-card"><figcaption>${esc(title)}${unit?` <small>· ${esc(unit)}</small>`:''}</figcaption><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">${shapes}${labels}</svg><details><summary>Исходные данные</summary><div class="md-table-scroll"><table class="md-table"><thead><tr><th>Категория</th><th>${esc(unit||'Значение')}</th></tr></thead><tbody>${rows}</tbody></table></div></details></figure>`;
  }
  function enhanceCitations(container, message) {
    const sources = message.sources || [];
    const lookup = new Map(sources.map((source, index) => [
      message.citationFormat === 1 ? source.reference : String(index + 1), source
    ]));
    const pattern = message.citationFormat === 1 ? /\[(S[0-9a-f]{8})(?::[^\]\n]*)?\]/g : /\[(\d{1,2})\]/g;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement?.closest('a,code,pre,button,svg')) nodes.push(node);
    }
    for (const node of nodes) {
      const fragment = document.createDocumentFragment();
      let end = 0;
      for (const match of node.nodeValue.matchAll(pattern)) {
        const source = lookup.get(match[1]);
        const href = source && onlyLink(source.url);
        if (!href && message.citationFormat !== 1) continue;
        fragment.append(node.nodeValue.slice(end, match.index));
        if (href && (message.citationFormat !== 1 || source.cited)) {
          const link = document.createElement('a');
          link.className = 'citation-ref';
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = source.title || new URL(href).hostname;
          fragment.append('(', link, ')');
        }
        end = match.index + match[0].length;
      }
      if (end) {
        fragment.append(node.nodeValue.slice(end));
        node.replaceWith(fragment);
      }
    }
  }
  function fileTile(a) {
    const image = /^image\//.test(a.mime || '') && onlyImage(a.data);
    return `<div class="file-tile">${image ? `<img src="${esc(image)}" alt="">` : icon('file')}<span title="${esc(a.name)}">${esc(a.name)}</span></div>`;
  }
  function sourceList(sources) {
    const labels = { read: 'Прочитано', unavailable: 'Недоступно', timeout: 'Тайм-аут', short: 'Недостаточно текста', error:'Ошибка загрузки' };
    return sources.map(source => {
      const url = onlyLink(source.url);
      if (!url) return '';
      const status = source.quote ? 'Цитата сверена' : labels[source.readStatus] || 'Найдено';
      return `<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(source.title)}">${esc(source.title || new URL(url).hostname)}</a>
        <small title="${esc(source.readError || status)}">${esc(new URL(url).hostname.replace(/^www\./, ''))} · ${status}${source.preferred?' · приоритет':''}${source.datePublished?' · '+esc(source.datePublished):''}${source.fromContext ? ' · из беседы' : ''}${source.readError ? ' · ' + esc(source.readError) : ''}</small>
        ${source.quote ? `<q>${esc(source.quote)}</q>` : ''}</li>`;
    }).join('');
  }
  const stageNames={search:'Ищу информацию',read:'Изучаю источники',verify:'Проверяю данные',answer:'Формирую ответ'};
  function stage(message, type) {
    const stages=message.activity.stages;
    if(stages.at(-1)?.type===type)return stages.at(-1);
    const step={type,items:[],references:[]};
    stages.push(step);
    return step;
  }
  const scroll = $('scrollRegion');
  let renderedChat = null;
  let pageEnd = null;
  const historySize = 70;
  $('olderMessages').onclick=()=>{
    const total=getChat()?.messages.length||0;
    pageEnd=Math.max(historySize,(pageEnd??total)-historySize+10);
    renderConversation();
    scroll.scrollTop=0;
  };
  $('newerMessages').onclick=()=>{
    const total=getChat()?.messages.length||0;
    pageEnd=pageEnd+historySize-10>=total?null:pageEnd+historySize-10;
    renderConversation();
    if(pageEnd===null) scrollToEnd();
    else scroll.scrollTop=0;
  };
  const atEnd = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 64;
  const showJump = () => $('jumpLatest').classList.toggle('hidden',$('mainArea').classList.contains('is-empty')||pageEnd===null&&atEnd());
  function scrollToEnd() { scroll.scrollTop = scroll.scrollHeight; showJump(); }
  scroll.addEventListener('scroll', showJump, { passive: true });
  $('jumpLatest').onclick = ()=>{if(pageEnd!==null){pageEnd=null;renderConversation();}scrollToEnd();};
  function messageActions(message, index) {
    const button = (action, symbol, label) => `<button data-act="${action}" data-index="${index}" title="${label}" aria-label="${label}">${icon(symbol)}</button>`;
    return `<div class="msg-actions">${message.role === 'user'
      ? button('edit', 'edit', 'Изменить сообщение') + (message.content ? button('copy', 'copy', 'Копировать сообщение') : '')
      : (message.content ? button('copy', 'copy', 'Копировать ответ') : '') + button('retry', 'retry', 'Повторить запрос')+
        (message.task?.resumable?button('resume-task','play','Возобновить задачу'):
          message.content&&['stopped','limit','interrupted'].includes(message.completion)?button('continue-answer','play','Продолжить ответ'):'' )}</div>`;
  }
  function renderConversation() {
    const root = $('conversation'), chat = getChat(), hasMessages = !!chat?.messages.length;
    const main=$('mainArea'), composer=$('composer'), enterTurn=main.classList.contains('is-empty')&&hasMessages&&state.busy;
    const oldPosition=enterTurn&&!reducedMotion.matches?composer.getBoundingClientRect().top:null;
    releaseMascot();
    const stick = renderedChat !== state.chatId || atEnd();
    if (renderedChat!==state.chatId) pageEnd=null;
    renderedChat = state.chatId;
    const messages = chat?.messages||[];
    const end = Math.min(pageEnd??messages.length,messages.length), start=Math.max(0,end-historySize);
    $('historyWindow').classList.toggle('hidden',!start&&pageEnd===null);
    $('olderMessages').hidden=!start;
    $('newerMessages').hidden=pageEnd===null;
    $('welcome').classList.toggle('hidden', hasMessages);
    $('suggestions').classList.toggle('hidden',hasMessages);
    main.classList.toggle('is-empty',!hasMessages);
    root.classList.toggle('hidden', !hasMessages);
    root.innerHTML = messages.slice(start,end).map((m, offset) => {
      const index=start+offset;
      if (m.role === 'user') {
        const files = m.attachments?.length ? `<div class="msg-files">${m.attachments.map(fileTile).join('')}</div>` : '';
        return `<article class="message user" aria-label="Вы" data-id="${esc(m.id)}">${files}${m.content ? `<div class="user-bubble">${esc(m.content)}</div>` : ''}${messageActions(m, index)}</article>`;
      }
      const live = state.busy && state.streamingId === m.id;
      return `<article class="message assistant" aria-label="Ответ ассистента" data-id="${esc(m.id)}">
        <button type="button" class="compact-work" aria-controls="contextPanel" data-open-work>
          <span class="dabi-sprite" aria-hidden="true"></span><span class="work-indicator" aria-hidden="true"></span>
          <span class="compact-work-copy"><span data-work-status role="status"></span><span data-work-progress hidden></span></span>${icon('chevron-right')}
        </button>
        <details class="model-thought" data-keep="thought" ${openDetails.has(m.id+':thought')?'open':''} hidden>
          <summary>${icon('brain')} Рассуждения модели ${icon('chevron-down')}</summary><pre aria-label="Рассуждения модели" tabindex="0"></pre>
        </details>
        <div data-execution-runs></div>
        <div class="message-content" data-live-content><div data-stream-text></div><div data-stream-media></div></div>
        <div data-artifact-files></div>
        <details class="response-sources" data-keep="sources" ${openDetails.has(m.id+':sources')?'open':''} hidden>
          <summary><span></span>${icon('chevron-down')}</summary><div data-source-groups></div>
        </details>
        <div class="message-project" data-project-link hidden></div>
        <details class="generation-stats" data-keep="stats" ${(statsExpanded.get(m.id)??(generationMode()==='detailed'))?'open':''} hidden>
          <summary><span>Статистика генерации</span><span data-stats-status></span><time data-stats-clock></time>${icon('chevron-down')}</summary>
          <div data-stats-body></div>
        </details>
        <p class="answer-note" role="status" hidden></p><div class="error-text" role="alert" hidden></div><details class="error-detail" hidden><summary>Технические подробности</summary><pre></pre></details>${!live ? messageActions(m, index) : ''}</article>`;
    }).join('');
    [...root.children].forEach((article, index) => {
      const m = chat.messages[start+index];
      if (m.role === 'user') return;

      updateAnswer(article, m, state.busy && state.streamingId === m.id);
    });
    if (stick) scrollToEnd();
    else showJump();
    renderWorkPanel(true);
    renderOverview();
    if (oldPosition!=null) {
      const delta=oldPosition-composer.getBoundingClientRect().top;
      composer.animate([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}],{
        duration:240,easing:'cubic-bezier(.2,.75,.25,1)'
      });
    }
  }
  function mediaMarkup(item) {
    if (item?.kind !== 'image') return '';
    if(item.generated===true&&/^\/api\/images\/files\/[\w-]{1,80}\/[a-f\d-]{36}\.(?:png|jpg|webp)$/iu.test(item.url)){
      const url=esc(item.url),alt=esc(item.alt||'Изображение');
      return '<figure class="response-image generated-image"><button type="button" class="media-open" data-media-src="'+url+'" aria-label="Увеличить изображение"><img src="'+url+'" alt="'+alt+'" loading="lazy"></button>'+
        '<figcaption><strong>'+esc(item.label||'Изображение')+'</strong><div class="horizontal-actions">'+
        '<a href="'+url+'" download>Скачать</a><button type="button" class="button secondary small" data-image-edit="'+url+'">Изменить</button>'+
        '<button type="button" class="button secondary small" data-image-repeat="'+esc(item.id)+'">Повторить</button></div><small hidden>Изображение не загрузилось</small></figcaption></figure>';
    }
    const url=onlyLink(item.url),source=onlyLink(item.sourceUrl);
    if(!url||!source) return '';
    const title=esc(item.alt||'Изображение'), domain=esc(new URL(source).hostname.replace(/^www\./u,''));
    return '<figure class="response-image"><button type="button" class="media-open" data-media-src="'+esc(url)+'" data-media-source="'+esc(source)+'" aria-label="Увеличить изображение"><img src="'+esc(url)+'" alt="'+title+'" loading="lazy" referrerpolicy="no-referrer"></button>'+
      '<figcaption><strong>'+title+'</strong><a href="'+esc(source)+'" target="_blank" rel="noopener noreferrer">'+domain+' ↗</a><small hidden>Изображение не загрузилось</small></figcaption></figure>';
  }
  const statsNumber = new Intl.NumberFormat('ru', {maximumFractionDigits:1});
  const statsSeconds = new Intl.NumberFormat('ru',{maximumFractionDigits:2});
  const formatDuration = value => value==null?'Нет данных':value<1000?statsNumber.format(value)+' мс':statsSeconds.format(value/1000)+' с';
  const generationStatusLabel = stats => stats.reason==='evidence_partial'&&stats.search?.answerStatus==='completed' ?
    'Ответ готов' : stats.reason==='evidence_partial'&&stats.status==='paused' ?
    statsStatus.partial : statsStatus[stats.status]||'';
  const statsStatus = {running:'Выполняется',completed:'Готово',partial:'Частичный результат',failed:'Ошибка',paused:'Приостановлено',cancelled:'Остановлено'};
  const statsReasons={length:'Лимит вывода',steps:'Лимит раундов',context:'Лимит контекста',timeout:'Тайм-аут',
    budget:'Бюджет расходов',pricing:'Требуются тарифы',stopped:'Остановка пользователем',interrupted:'Поток прерван',
    tool:'Ошибка инструмента',tool_protocol:'Незавершённый вызов инструмента',provider:'Ошибка провайдера',network:'Ошибка сети',server:'Ошибка сервера',
    internal:'Внутренняя ошибка',storage:'Ошибка сохранения',reasoning:'Ошибка настроек рассуждения',
    ollama:'Ошибка Ollama',gpu:'Ошибка GPU',no_progress:'Нет прогресса',tool_budget:'Лимит инструментов',
    tool_unavailable:'Инструмент недоступен',folder_revoked:'Доступ к папке отозван',evidence_partial:'Частичный результат'};
  function updateStatsClock(article, message) {
    const node=article?.querySelector('[data-stats-clock]');
    if (!node) return;
    const start=responseClocks.get(message), stats=message.generationStats;
    const time=stats?.clientTotalMs??(start!==undefined?performance.now()-start:stats?.totalMs);
    if (time!=null) {
      const value=clockText(time);
      if (node.textContent!==value) node.textContent=value;
    }
  }
  function updateGenerationStats(article,message) {
    const panel=article.querySelector('[data-keep=stats]'), stats=message.generationStats;
    panel.hidden=!stats||generationMode()==='hidden';
    if (panel.hidden) return;
    updateStatsClock(article,message);
    if (panel.record===stats) return;
    panel.record=stats;
    panel.querySelector('[data-stats-status]').textContent=stats.status==='running'&&!responseClocks.has(message)?'Прервано':generationStatusLabel(stats);
    const summary=summarizeGeneration(stats);
    const amount=({value,partial,estimated},suffix='')=>value==null?'Нет данных':(estimated?'≈ ':'')+statsNumber.format(value)+suffix+(partial?' · частично':'');
    const usd=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'USD',maximumFractionDigits:6});
    const current=stats.calls?.at(-1);
    const currentInput=current?.usage.input??current?.estimated?.input;
    const rows=[
      ['Модель',stats.modelName||stats.modelId||message.model],
      ['ID модели',stats.modelName&&stats.modelName!==stats.modelId?stats.modelId:null],
      ['Провайдер',stats.provider],['Запрос',stats.requestId],['Задача',stats.taskId],
      ['Причина завершения',statsReasons[stats.reason]||(
        stats.status==='completed'?'Работа завершена':stats.reason||stats.modelFinishReason)],
      ['На сервере',stats.totalMs==null?null:clockText(stats.totalMs)],
      ['Первый фрагмент провайдера',formatDuration(stats.firstProviderMs)],
      ['До первого поиска',formatDuration(stats.search?.firstSearchMs)],
      ['До первого веб-инструмента',formatDuration(stats.search?.firstToolMs)],
      ['До показа текста',formatDuration(stats.firstVisibleMs)],
      ['Опубликованные блоки',stats.search?.publishedBlocks],['Сверенные исправления',stats.search?.repaired],
      ['До текста модельного ответа',formatDuration(stats.firstAnswerMs)],
      ['До отправки текста сервером',formatDuration(stats.firstPublishedMs)],
      ['От получения до показа',formatDuration(stats.renderLagMs)],
      ['Входные токены',amount(summary.tokens.input)],['Выходные токены',amount(summary.tokens.output)],
      ['Всего токенов'+(summary.totalCalculated?' · сумма':''),amount(summary.tokens.total)],['Токены рассуждений',summary.tokens.reasoning.value==null?null:amount(summary.tokens.reasoning)],
      ['Текст ответа',summary.streamed.answer.value==null?null:amount(summary.streamed.answer)],
      ['Аргументы инструментов',summary.streamed.tool.value==null?null:amount(summary.streamed.tool)],
      ['Вход текущего вызова',currentInput==null?null:amount({value:currentInput,estimated:current.usage.input==null})+
        (current.window?' / '+statsNumber.format(current.window):'')],
      ['Из KV-кэша в последнем вызове',current?.timing.cachedInput],
      ['Видимые рассуждения',formatDuration(current?.timing.visibleThoughtMs)],
      ['Видимый текст',formatDuration(current?.timing.visibleAnswerMs)],
      ['Стоимость по настроенным тарифам',summary.cost.value==null?null:'≈ '+usd.format(summary.cost.value)+(summary.cost.partial?' · частично':'')],
      ['Скорость генерации'+(summary.generation.value!=null&&!summary.generationNative?' · расчёт':''),amount(summary.generation,' ток/с')],
      ['Скорость входного контекста · расчёт',summary.prompt.value==null?null:amount(summary.prompt,' ток/с')],
      ['Генерация по данным провайдера',summary.generation.ms==null?null:formatDuration(summary.generation.ms)+(summary.generation.partial?' · частично':'')],
      ['Загрузка модели',summary.loadMs==null?null:formatDuration(summary.loadMs)+(summary.loadPartial?' · частично':'')],
      ['Модельные вызовы',stats.calls?.length],['Вызовы инструментов',stats.tools?.calls],['Успешные вызовы',stats.tools?.success],
      ['Ошибки инструментов',stats.tools?.errors],['Повторы модели',summary.modelRetries],['Повторы инструментов',stats.tools?.retries],
      ['Поисковые запросы',stats.search?.searchQueries],['Повторы поиска',stats.search?.retries],
      ['Запросы к провайдеру',stats.search?.webRequests],['Результаты до отбора',stats.search?.foundRaw],
      ['Отсеяно',stats.search?.filtered],['Неудачные чтения',stats.search?.failedReads],
      ['Кеш выдачи',stats.search?.searchCacheHits],['Кеш страниц',stats.search?.pageCacheHits],
      ['Фрагменты доказательств',stats.search?.evidence],['Подтверждённые утверждения',stats.search?.verified],
      ['Исключённые утверждения',stats.search?.rejected],
      ['Неподтверждённые утверждения',stats.search?.unverified],
      ['URL, запрошенные моделью',stats.search?.direct],
      ['Недоступные страницы',stats.search?.unavailable],
      ['Найдено источников',stats.search?.found],['Прочитано источников',stats.search?.read],
      ['Использовано источников',stats.search?.used],['Из предыдущего хода',stats.search?.reused||null],
      ['Проверка сведений',verificationLabel[stats.search?.verification]]
    ];
    const list=items=>`<dl class="stats-grid">${items.filter(([,value])=>value!=null&&value!=='').map(([key,value])=>
      `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
    const phases=Object.entries(phaseLabels).filter(([key])=>stats.phases?.[key]!==undefined)
      .map(([key,title])=>[title,formatDuration(stats.phases[key])]);
    const issues=Object.entries(stats.issues||{});
    const calls=(stats.calls||[]).map((call,index)=>[`${index+1}. ${phaseLabels[call.role]}`,[
      call.status==='running'?'выполняется':formatDuration(call.durationMs),
      call.status==='failed'?'ошибка':null,
      call.status==='cancelled'?'остановлен':null,
      call.retry?'повтор':null,
      call.finishReason||null,
      call.usage.input==null?null:statsNumber.format(call.usage.input)+' вх.',
      call.usage.output==null?null:statsNumber.format(call.usage.output)+' вых.',
      call.costUsd==null?null:'≈ '+usd.format(call.costUsd)
    ].filter(Boolean).join(' · ')]);
    panel.querySelector('[data-stats-body]').innerHTML=list(rows)+
      (phases.length?`<h4>Этапы</h4>${list(phases)}`:'')+
      (calls.length?`<h4>Модельные вызовы</h4>${list(calls)}`:'')+
      (issues.length?`<h4>Диагностика</h4>${list(issues)}`:'');
  }
  function updateAnswer(article, message, live, celebrate=false) {
    compactWork(article.querySelector('[data-open-work]'),message,live,{celebrate,quotes:mascotPreferences.quotes});
    responseDetails(article,message,sourceList,esc);
    if (getChat()?.showReasoning===false) article.querySelector('[data-keep=thought]')?.setAttribute('hidden','');
    const root = article.querySelector('[data-stream-text]');
    if (root.raw !== message.content || root.sources !== message.sources || root.live!==live) {
      let blocks;
      try {
        // Tokenize the whole message so lists, fences and reference links share context.
        blocks = markedApi.lexer(message.content || '').filter(token => token.type !== 'space')
          .map(token => {
            if(token.type==='code'&&isResponseFileFence(token.lang)&&!responseFenceClosed(token.raw||''))
              return '<p class="help">'+(live?'Готовлю файл…':'Формирование файла прервано.')+'</p>';
            return message.localFolderAnswer ? markedApi.parser([token],{...markedApi.defaults,renderer:folderRenderer}) :
              markedApi.parser([token]);
          });
      } catch {
        blocks = [`<p>${esc(message.content)}</p>`];
      }
      while (root.children.length > blocks.length) root.lastElementChild.remove();
      for (const [index, html] of blocks.entries()) {
        const previous = root.children[index];
        if (previous?.markup === html && root.sources === message.sources) continue;
        const block = document.createElement('div');
        block.className = 'stream-block';
        block.markup = html;
        block.innerHTML = html;
        for (const image of block.querySelectorAll('img.rich-image')) {
          image.referrerPolicy='no-referrer';
          const url=onlyImage(image.getAttribute('src'));
          if (!url) continue;
          const trigger=document.createElement('button');
          trigger.type='button';
          trigger.className='media-open inline-image-open';
          trigger.setAttribute('aria-label','Увеличить изображение');
          trigger.dataset.mediaSrc=url;
          trigger.dataset.mediaSource=onlyLink(message.media?.find(item=>item.url===url)?.sourceUrl);
          image.replaceWith(trigger);
          trigger.append(image);
          image.addEventListener('error',()=>{
            const fallback=document.createElement('span');
            fallback.textContent=image.alt||'Изображение не загрузилось';
            trigger.replaceWith(fallback);
          },{once:true});
        }
        enhanceCitations(block, message);
        if (window.renderMathInElement && /[$\\]/.test(block.textContent)) window.renderMathInElement(block,{
          delimiters:[{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'\\(',right:'\\)',display:false},{left:'$',right:'$',display:false}],
          output:'mathml',throwOnError:false,maxExpand:100,trust:false
        });
        if (previous) previous.replaceWith(block);
        else root.append(block);
      }
      root.raw = message.content;
      root.sources = message.sources;
      root.live = live;
    }
    const shownAt=responseClocks.get(message);
    if (shownAt!==undefined && message.generationStats?.firstVisibleMs==null && root.textContent?.trim() && !document.hidden) {
      const firstVisibleMs=Math.round(performance.now()-shownAt);
      const firstReceivedMs=message.generationStats?.firstReceivedMs;
      message.generationStats={...message.generationStats,firstVisibleMs,
        ...(Number.isFinite(firstReceivedMs)?{renderLagMs:Math.max(0,firstVisibleMs-firstReceivedMs)}:{})};
      const chat=getChat();
      if (!live && chat) void saveNow(chat.id).catch(()=>{});
    }
    updateGenerationStats(article,message);
    updateExecutionRuns(article,message,live);
    const files=article.querySelector('[data-artifact-files]');
    if(files.items!==message.artifacts){
      files.items=message.artifacts;
      files.innerHTML=artifactCards(message.artifacts);
      for(const button of files.querySelectorAll('[data-file-project]'))button.onclick=()=>{
        setContext('workspace');workspace.openProject(button.dataset.fileProject);
      };
    }
    const media = article.querySelector('[data-stream-media]');
    if (media.items !== message.media) {
      media.innerHTML = message.localFolderAnswer ? '' : (message.media || []).map(mediaMarkup).join('');
      media.items = message.media;
      for (const img of media.querySelectorAll('img')) {
        img.addEventListener('error',()=>{const figure=img.closest('figure');figure.querySelector('button').hidden=true;figure.querySelector('small').hidden=false;},{once:true});
      }
    }
    const error = article.querySelector('.error-text');
    if (error.textContent !== (message.error || '')) error.textContent = message.error || '';
    error.hidden = !message.error;
    article.classList.toggle('has-error',!!message.error);
    const note = article.querySelector('.answer-note');
    const text = message.warning || (message.provisionalAnswer?(live?'Предварительный ответ · источники ещё проверяются':'Предварительный ответ · проверка не завершена'):
      {stopped:'Ответ остановлен.',interrupted:'Поток прервался. Сохранена доступная часть.',limit:'Достигнут лимит модели.',
        unavailable:'Требуемое действие недоступно.',partial:message.generationStats?.search?.answerStatus==='completed'?
          '':'Ответ составлен по доступным результатам.'}[message.completion] || '');
    if (note.textContent!==text) note.textContent=text;
    note.hidden = !text;
    const technical=article.querySelector('.error-detail');
    technical.hidden=!message.errorDetail;
    technical.querySelector('pre').textContent=message.errorDetail||'';
    const project = article.querySelector('[data-project-link]');
    if (project.record!==message.project) {
      project.replaceChildren();
      project.record=message.project;
      if (message.project?.id) {
        const open = document.createElement('button');
        open.type='button';
        open.className='button secondary small';
        open.textContent='Открыть проект · '+message.project.name;
        open.onclick=()=>{setContext('workspace');workspace.openProject(message.project.id);};
        project.append(open);
        if (message.project.download) {
          const link=document.createElement('a');
          link.href='/api/workspace/export?'+new URLSearchParams({chatId:state.chatId,projectId:message.project.id});
          link.textContent='Скачать ZIP';
          project.append(link);
        }
      }
      project.hidden=!message.project?.id;
    }
  }
  function patchStreamingMessage(message, live) {
    const article = [...$('conversation').children].find(el => el.dataset.id === message.id);
    if (!article) return;
    const stick = atEnd() && (getSelection()?.isCollapsed ?? true);
    updateAnswer(article, message, live, !live);
    renderWorkPanel();
    renderOverview();
    if (!live && !article.querySelector('.msg-actions')) {
      const index = getChat()?.messages.findIndex(m => m.id === message.id);
      if (index >= 0) article.insertAdjacentHTML('beforeend', messageActions(message, index));
    }
    if (stick) scrollToEnd();
    else showJump();
  }
  function updateExecutionRuns(article,message,live){
    const root=article.querySelector('[data-execution-runs]');
    if(root.runs===message.executionRuns&&root.live===live)return;
    const opened=new Set([...root.querySelectorAll('details[open]')].map(node=>node.dataset.run));
    root.runs=message.executionRuns;
    root.live=live;
    const states={running:'выполняется',completed:'завершено',error:'ошибка',cancelled:'остановлено'};
    root.innerHTML=(message.executionRuns||[]).map(run=>{
      const state=run.state==='running'&&!live?'cancelled':run.state;
      const label=run.code?'Выполнение Python':'Файлы Python';
      const streams=[['STDOUT',run.stdout],['STDERR',run.stderr]].filter(([,text])=>text);
      const metadata=[states[state],Number.isInteger(run.exitCode)?'код '+run.exitCode:null,
        run.durationMs>=0?(run.durationMs/1000).toLocaleString('ru-RU',{maximumFractionDigits:2})+' с':null].filter(Boolean).join(' · ');
      return `<details class="model-thought execution-run" data-run="${esc(run.id)}" ${opened.has(run.id)?'open':''}>
        <summary>${icon('code')} ${label}<small>${esc(metadata)}</small>${icon('chevron-down')}</summary>
        ${run.code?`<button class="button secondary small" type="button" data-copy-execution="${esc(run.id)}">Копировать код</button><pre tabindex="0">${esc(run.code)}</pre>`:''}
        ${streams.map(([name,text])=>`<div class="execution-output"><strong>${name}</strong><pre tabindex="0">${esc(text)}</pre></div>`).join('')}
        ${run.truncated?'<p class="help">Вывод сокращён.</p>':''}</details>${artifactCards(run.files)}`;
    }).join('');
    for(const button of root.querySelectorAll('[data-copy-execution]'))button.onclick=()=>{
      const run=message.executionRuns.find(item=>item.id===button.dataset.copyExecution);
      if(run?.code)void copy(run.code);
    };
  }
  function artifactCards(files=[]){
    const downloads=files.filter(file=>/^\/api\/execution\/files\/[\w-]{1,80}\/[a-f\d-]{36}$/u.test(file?.href));
    if(!downloads.length)return '';
    return `<div class="msg-files">${downloads.map(file=>`<div class="file-artifact"><a class="file-tile" href="${esc(file.href)}" download>${icon('file')}
      <span title="${esc(file.name)}">${esc(file.name)} <small>· ${new Intl.NumberFormat('ru-RU').format(file.size)} Б · Скачать</small></span></a>
      ${file.projectId?`<button class="button secondary small" type="button" data-file-project="${esc(file.projectId)}">Открыть в артефактах</button>`:''}</div>`).join('')}</div>`;
  }
  function requestRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      const message = getChat()?.messages.find(m => m.id === state.streamingId);
      if (message) patchStreamingMessage(message, true);
    });
  }
  function renderAttachments() {
    contextWindow.schedule();
    const root=$('attachmentPreview');root.replaceChildren();root.classList.toggle('hidden',!state.attachments.length);
    state.attachments.forEach((a,i)=>{const div=document.createElement('div');div.className='attach-pill';if(a.mime?.startsWith('image/')){const img=document.createElement('img');img.src=a.data;img.alt=a.name;div.append(img);}else{const ico=document.createElement('span');ico.innerHTML=icon('file');div.append(ico);}
      const title=document.createElement('span');title.className='attach-title';title.title=a.name;title.textContent=a.name;
      const remove=document.createElement('button');remove.textContent='×';remove.title='Удалить вложение';remove.onclick=()=>{state.attachments.splice(i,1);renderAttachments();};div.append(title,remove);root.append(div);
    });
  }
  let inputMotion;
  function resizeInput(event){
    const el=$('messageInput'), motion=event?.type==='input'&&!reducedMotion.matches;
    const previous=motion?el.getBoundingClientRect().height:0;
    inputMotion?.cancel();
    el.style.height='auto';
    const limit=mobileViewportHeight?Math.max(64,Math.min(205,Math.floor(mobileViewportHeight*.28))):205;
    const target=Math.min(limit,Math.max(45,el.scrollHeight));
    el.style.height=target+'px';
    if (motion && Math.abs(previous-target)>1) {
      inputMotion=el.animate([{height:previous+'px'},{height:target+'px'}],{duration:155,easing:'ease-out'});
    }
    contextWindow.schedule();
  }
  function renderEverything(){renderChats();renderModels();renderConversation();renderAttachments();resizeInput();updateSearchButton();}
  function readAsDataUrl(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Не удалось прочитать файл.'));reader.readAsDataURL(file);});}
  const fileActions = new Set();
  async function addFiles(files) {
    if (!files?.length) return;
    const attachments = state.attachments;
    if (fileActions.has(attachments)) return;
    fileActions.add(attachments);
    const batch = [...files];
    let total=attachments.reduce((n,f)=>n+(f.size||0),0);
    for(const f of batch){if(attachments.length>=6){toast('Максимум 6 вложений в одном сообщении.');break;}
      if(f.size>8_900_000){toast(`«${f.name}» больше 9 МБ.`);continue;}
      if(total+f.size>19_000_000){toast('Общий размер вложений ограничен 19 МБ.');break;}
      try{const data=await readAsDataUrl(f);attachments.push({id:newId(),name:f.name.slice(0,160),mime:f.type||'application/octet-stream',size:f.size,data});total+=f.size;
        if(!(/^(image\/(png|jpeg|gif|webp)|text\/|application\/(json|pdf|xml|javascript))/i.test(f.type)||/\.(txt|md|csv|docx|json|js|mjs|ts|py|html|css|xml|yaml|yml|log|ini|toml|sql|java|cs|cpp|c|h|rs|go|sh|ps1|svg)$/i.test(f.name)))toast(`«${f.name}» прикреплён, но содержимое этого формата модель не прочитает.`);
        if(/\.pdf$/i.test(f.name)&&state.selected?.kind==='ollama')toast('PDF для Ollama пока нельзя прочитать напрямую; используйте текстовый файл или совместимый API.');}
      catch(e){toast(e.message);}
    }
    fileActions.delete(attachments);
    if (state.attachments===attachments) renderAttachments();
  }
  function updateSearchButton(){
    contextWindow.schedule();
    const settings = state.config?.search;
    const button = $('webSwitch');
    const available = Boolean(settings?.enabled && settings.maxQueries>0);
    const enabled = available && state.searchMode!=='off';
    button.setAttribute('aria-pressed',String(enabled));
    button.title = !available?'Веб-поиск отключён в настройках':enabled?'Веб-поиск включён по необходимости':'Веб-поиск выключен';
    button.querySelector('[data-web-label]').textContent = enabled?'Вкл':'Выкл';
    renderOverview();
  }
  function updateSendButton(){const button=$('sendButton');button.classList.toggle('is-stop',state.busy);button.innerHTML=icon(state.busy?'stop':'arrow-up');button.title=state.busy?'Остановить ответ':'Отправить сообщение';button.setAttribute('aria-label',button.title);renderQuickReasoning();}
  function modelHistory(history) {
    const messages = [], encoder = new TextEncoder();
    let remaining = 30_000_000;
    for (const m of history.slice(-180).reverse()) {
      if (m.role !== 'user' && (m.role !== 'assistant' || m.localFolderAnswer || !m.content?.trim())) continue;
      const entry = { role: m.role, content: m.content.slice(0, 140_000),
        ...(m.role === 'user' && m.attachments?.length ? { attachments: m.attachments } : {}),
        ...(m.role === 'assistant' && m.sources?.length ? { sources: m.sources } : {}) };
      let size = encoder.encode(JSON.stringify(entry)).length + 1;
      if (size > remaining && entry.attachments && messages.length) {
        delete entry.attachments;
        const note = '\n\n[Более ранние вложения не помещаются в запрос: ' + m.attachments.map(a => a.name).join(', ') + ']';
        entry.content = entry.content.slice(0, 140_000 - note.length) + note;
        size = encoder.encode(JSON.stringify(entry)).length + 1;
      }
      if (size > remaining) break;
      remaining -= size;
      messages.push(entry);
    }
    messages.reverse();
    while (messages[0]?.role === 'assistant') messages.shift();
    return messages;
  }
  async function refreshTask(chat,waitForStop=false){
    if(!chat||chat.temporary||!chat.messages.some(message=>message.role==='assistant'))return;
    try{
      let result;
      for(let attempt=0;attempt<(waitForStop?5:1);attempt++){
        result=await api('/api/tasks?'+new URLSearchParams({chatId:chat.id}));
        if(result.task?.state!=='running')break;
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      if(state.busy||!result?.task)return;
      const {id,replyId,resumable}=result.task;
      const message=chat.messages.find(item=>item.id===replyId);
      if(message){message.task={id,resumable};if(state.chatId===chat.id)renderConversation();}
    }catch{/* Tasks may be unavailable while chat history remains readable. */}
  }
  async function sendMessage({retryIndex,edit,resumeIndex,continueAnswer=false}={}) {
    if(!historyReady){toast('Дождитесь загрузки истории.');return;}
    if(state.busy)return;
    const input=$('messageInput'),text=continueAnswer?'Продолжи незавершённый ответ с места остановки.':input.value.trim();
    let c=getChat();
    const resume=c?.messages[resumeIndex];
    if(resumeIndex!==undefined&&(!resume?.task?.resumable||c.messages.at(-1)!==resume))return;
    const command=!resume&&!edit&&retryIndex===undefined&&/^\/(image(?:-edit|-agent)?)(?:\s+|$)([\s\S]*)$/u.exec(text);
    let imageAction,imageAuthorization=false;
    if(command){
      if(c?.temporary){toast('Генерация изображений доступна в обычном чате.');return;}
      const prompt=command[2].trim();
      if(!prompt){toast('Опишите, какое изображение нужно.');return;}
      const provider=state.config?.images?.provider;
      if(!provider||provider==='off'){openSettings('images');toast('Сначала настройте провайдера изображений.');return;}
      if(provider==='openai'){
        imageAuthorization=confirm('OpenAI получит описание и исходное изображение, если оно выбрано для правки. Запрос может тарифицироваться. Продолжить?');
        if(!imageAuthorization)return;
      }
      if(command[1]!=='image-agent'){
        const previous=selectedImageSource||c?.messages.findLast(message=>message.media?.some(item=>item.generated))?.media.find(item=>item.generated)?.url;
        imageAction={kind:command[1]==='image-edit'?'edit':'generate',prompt,previous,approved:imageAuthorization};
      }
    }
    const memory=!resume&&!edit&&retryIndex===undefined&&rememberCommand(text);
    if(memory) {
      if(c?.temporary){toast('Память доступна в обычном чате.');return;}
      if(state.attachments.length){toast('Команда памяти принимает только текст.');return;}
      try {
        await api('/api/memory',jsonOpts('POST',{action:'save',...memory,chatId:c?.id,projectId:workspace.context().projectId}));
        if(input.value.trim()===text){input.value='';resizeInput();updateSendButton();}
        toast('Запись сохранена в памяти.');
      } catch(error) {toast(error.message);}
      return;
    }
    if(!resume&&!imageAction&&!state.selected){togglePopup('modelPopup');return;}
    if(!resume&&!imageAction&&memoryPending?.key===identity(state.selected)){toast('Дождитесь завершения операции с моделью.');return;}
    if(!resume&&!imageAction&&(state.modelInfo||state.models.find(entry=>sameModel(entry,state.selected))?.record)?.capabilities?.text===false){toast("Для этой модели нужен отдельный API. Выберите текстовую модель в поле ввода.");return;}
    if(c && historySaving.isDeleting(c.id)){toast('Дождитесь сохранения удаления диалога.');return;}
    if(resume){
      resume.error='';resume.warning='';resume.completion=undefined;
    } else if (edit) {
      const index=c?.messages.findIndex(m=>m.id===edit.id);
      if (!(index>=0)) return;
      if (!edit.text && !c.messages[index].attachments?.length) { toast('Введите сообщение.'); return; }
      c.messages=c.messages.slice(0,index+1);
      c.messages[index]={...c.messages[index],content:edit.text};
      $('editModal').close();
    } else if (retryIndex!==undefined) {
      const index=c?.messages.findLastIndex((m,index)=>index<retryIndex&&m.role==='user');
      if (!(index>=0)) return;
      c.messages=c.messages.slice(0,index+1);
    } else {
      if (fileActions.has(state.attachments)) { toast('Подождите, пока файлы прикрепятся.'); return; }
      if (!text && !state.attachments.length) return;
      if(!c){c={id:newId(),title:'Новый чат',messages:[],createdAt:Date.now(),updatedAt:Date.now(),selection:state.selected,searchMode:state.searchMode,modelReasoning:pendingReasoning};state.chats.unshift(c);state.chatId=c.id;chatDrafts.delete(null);pendingReasoning={};}
      const m={id:newId(),role:'user',content:command?.[1]==='image-agent'?'Создай изображение: '+command[2].trim():text,
        attachments:continueAnswer?[]:state.attachments.map(f=>({...f})),time:Date.now()};
      c.messages.push(m);if(!continueAnswer){state.attachments=[];input.value='';}renderAttachments();resizeInput();
      if(imageAction)selectedImageSource='';
      if(c.title==='Новый чат')c.title=(imageAction?.prompt||text||m.attachments[0]?.name||'Чат с файлом').replace(/\s+/g,' ').slice(0,52);
    }
    if (pageEnd!==null) pageEnd=null;
    if((edit||retryIndex!==undefined)&&c.contextStart>=c.messages.length)c.contextStart=c.messages.length-1;
    c.updatedAt=Date.now();c.selection=state.selected;
    const messages=modelHistory(c.messages.slice(c.contextStart||0));
    const localFolderId=imageAction?null:localFolder.context();
    const assistant=resume||{id:newId(),role:'assistant',content:'',reasoning:'',sources:[],citationFormat:1,media:[],time:Date.now(),
      model:imageAction?(state.config.images.provider==='comfyui'?'ComfyUI':'OpenAI Images'):currentModel(),activity:{searchRequested:false,searchQueries:[],queriesUsed:0,queryLimit:0,searchError:'',stages:[]}};
    assistant.generationStats=cleanGenerationStats({version:1,status:'running',modelId:currentModel()});
    responseClocks.set(assistant,performance.now());
    if (localFolderId) assistant.localFolderAnswer=true;
    if(!resume)c.messages.push(assistant);
    const prepared=saveNow(c.id);
    void prepared.catch(()=>{});
    state.busy=true;state.streamingId=assistant.id;state.status='Ожидание ответа…';state.controller=new AbortController();contextWindow.schedule();updateSendButton();renderChats();renderConversation();
    const activeWorkspace=workspace.context();
    const codingActive=!!localFolderId&&!!localFolder.summary()?.coding;
    const managed=!resume&&!imageAction&&!c.temporary&&(codingActive||!continueAnswer&&!localFolderId&&activeWorkspace.enabled);
    const sourceMessage=c.messages.findLast(message=>message.role==='user');
    const payload=resume?{chatId:c.id,resumeTaskId:resume.task.id,...(localFolderId?{localFolderId}:{})}:imageAction?{chatId:c.id,imageAction,messages:messages.slice(-1)}:{...state.selected,reasoningMode:modelProfile(state.selected).active.reasoningMode||'auto',
      reasoningChoice:chatReasoning()[identity(state.selected)]??null,searchMode:state.searchMode,searchProtocol:4,messages,
      timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(imageAuthorization?{imageAuthorization:true}:{}),
      ...(c.temporary?{temporary:true}:{chatId:c.id,workspace:activeWorkspace,...(localFolderId?{localFolderId}:{})})};
    const controller=state.controller;
    let savedContent='', checkpoint;
    const timer=setInterval(()=>{
      if(!checkpoint&&assistant.content&&assistant.content!==savedContent){
        const content=assistant.content;
        checkpoint=saveNow(c.id).then(()=>{savedContent=content;}).catch(()=>{}).finally(()=>{checkpoint=null;});
      }
      if (generationMode()!=='hidden' && !document.hidden) {
        updateStatsClock($('conversation').querySelector('[data-id="'+assistant.id+'"]'),assistant);
      }
    },1000);
    const approvals=new Map();
    let resumeTextStarted=false;
    try {
      if(managed){
        try {await prepared;payload.task={userId:sourceMessage.id,replyId:assistant.id};}
        catch(error) {
          if(codingActive)throw error;
          assistant.warning='Контрольная точка недоступна. Запрос продолжится в обычном режиме.';
        }
      }
      const options=jsonOpts('POST',payload);
      if (localFolderId) options.headers['X-Dabi-Folder']='1';
      const response=await fetch('/api/chat',{...options,signal:controller.signal});
      if(!response.ok){const data=await response.json();throw Object.assign(Error(data.error||'Ошибка сервера DD.'),{detail:data.detail,category:data.category});}
      if(!response.body)throw Error('Сервер не вернул поток ответа.');
      const reader=response.body.getReader(),decode=new TextDecoder();let buf='', completed=false;
      const receive=line=>{if(!line.trim())return;const packet=JSON.parse(line);
        if(['delta','draft_answer','validated_output'].includes(packet.type)&&packet.text?.trim()&&assistant.generationStats.firstReceivedMs==null)
          assistant.generationStats.firstReceivedMs=Math.round(performance.now()-responseClocks.get(assistant));
        switch(packet.type){case 'search_decision':assistant.activity.searchRequested=!!packet.enabled;break;
          case 'search_budget':assistant.activity.queryLimit=packet.limit||0;assistant.activity.queriesUsed=packet.used||0;break;
          case 'media':if(packet.item?.kind==='image' && !assistant.media.some(item=>item.url===packet.item.url))assistant.media=[...assistant.media,packet.item].slice(0,6);break;
          case 'folder_consent':
          case 'folder_consent_closed':
            localFolder.receive(packet,c.id);
            if (packet.type==='folder_consent') state.status=packet.operation?'Ожидаю подтверждения действия':'Ожидаю согласия на передачу данных папки';
            break;
          case 'workspace':
            workspace.receive(packet);
            if (packet.project && ['create','open','write','export'].includes(packet.action)) {
              assistant.project={id:packet.project.id,name:packet.project.name,download:!!packet.download};
              if (['create','open'].includes(packet.action) && contextMode!=='workspace') setContext('workspace');
            }
            break;
          case 'agent_execution':keepAgentEvent(assistant,packet);break;
          case 'work_event':noteWork(assistant,keepWorkEvent(assistant,packet.event));break;
          case 'context_window':contextWindow.receive(packet.context);break;
          case 'extension_approval':approvals.set(packet.id,extensionApproval(packet,toast));break;
          case 'extension_approval_closed':approvals.get(packet.id)?.();approvals.delete(packet.id);break;
          case 'metrics': {
            const {firstReceivedMs,firstVisibleMs,renderLagMs}=assistant.generationStats;
            const stats=cleanGenerationStats({...packet,firstReceivedMs,firstVisibleMs,renderLagMs,
              search:{...assistant.generationStats.search,...packet.search}});
            if (stats) assistant.generationStats=stats;
            break;
          }
          case 'execution_run': {
            const previous=assistant.executionRuns||[];
            const run={...previous.find(item=>item.id===packet.run.id),...packet.run};
            assistant.executionRuns=[...previous.filter(item=>item.id!==run.id),run].slice(-8);
            if(run.state!=='running')void saveNow(c.id).catch(()=>{});
            break;
          }
          case 'execution_output':
            if(['stdout','stderr'].includes(packet.stream))assistant.executionRuns=assistant.executionRuns?.map(run=>run.id===packet.id?
              {...run,[packet.stream]:((run[packet.stream]||'')+packet.text).slice(0,12000)}:run);
            break;
          case 'execution_file': {
            const previous=assistant.executionRuns||[];
            const run=previous.find(item=>item.id===packet.id)||{id:packet.id,tool:'python_execute',state:'completed'};
            assistant.executionRuns=[...previous.filter(item=>item.id!==run.id),{...run,files:[...(run.files||[]),packet.file].slice(-8)}].slice(-8);
            void saveNow(c.id).catch(()=>{});
            break;
          }
          case 'artifact':
            assistant.artifacts=[...(assistant.artifacts||[]).filter(file=>file.href!==packet.file.href),packet.file].slice(-16);
            void saveNow(c.id).catch(()=>{});
            break;
          case 'research_metrics':
            assistant.generationStats=cleanGenerationStats({...assistant.generationStats,search:{...assistant.generationStats.search,...packet}});
            break;
          case 'delta':
            if(resume&&!resumeTextStarted){assistant.content='';resumeTextStarted=true;}
            assistant.content+=packet.text||'';assistant.provisionalAnswer=packet.provisional===true;assistant.workSignal={answer:true};state.status='Формирую ответ';stage(assistant,'answer');break;
          case 'reset_output':assistant.content='';assistant.provisionalAnswer=false;break;
          case 'draft_answer':assistant.content=packet.text||'';assistant.provisionalAnswer=true;break;
          case 'validated_output':assistant.content=packet.text||'';assistant.provisionalAnswer=packet.provisional===true;if(assistant.content)stage(assistant,'answer');break;
          case 'reasoning':assistant.reasoning+=packet.text||'';break;
          case 'reasoning_usage':assistant.reasoningTokens=packet.tokens;break;
          case 'search_query':if(packet.query?.trim()){assistant.activity.searchQueries.push(packet.query);assistant.activity.searchRequested=true;stage(assistant,'search').items.push(packet.query);}break;
          case 'search_error':assistant.activity.searchError=[assistant.activity.searchError,packet.text||'Ошибка поиска'].filter(Boolean).join('\n').slice(0,500);stage(assistant,'search').items.push(packet.text||'Ошибка поиска');break;
          case 'sources': {
            const previous=new Map(assistant.sources.map(source=>[source.reference,source.readStatus]));
            const step=assistant.activity.stages.at(-1);
            assistant.sources=packet.items||[];
            if(step && ['search','read','verify'].includes(step.type)) {
              const updated=assistant.sources.filter(source=>previous.get(source.reference)!==source.readStatus ||
                step.type==='verify'&&source.cited).map(source=>source.reference).filter(Boolean);
              step.references=[...new Set([...step.references,...updated])];
            }
            break;
          }
          case 'verified_claims':stage(assistant,'verify').items.push(...packet.items.map(item=>item.text));break;
          case 'status':state.status=packet.text;if(stageNames[packet.stage]&&packet.stage!=='answer')stage(assistant,packet.stage);break;
          case 'warning':
            if(packet.text)assistant.warning=[...new Set([...(assistant.warning?.split('\n')||[]),packet.text])].join('\n').slice(0,500);
            break;
          case 'error':assistant.error=packet.text;assistant.errorDetail=packet.detail;assistant.errorType=packet.category;completed=true;break;
          case 'task':
            if(packet.task?.id)assistant.task={id:packet.task.id,resumable:packet.task.resumable===true};
            if(packet.task?.state!=='running'){
              completed=true;
              if(['length','context','steps','tool_budget','budget'].includes(packet.task.reason))assistant.completion='limit';
              if(packet.task.state==='cancelled')assistant.completion='stopped';
            }
            break;
          case 'done':assistant.completion=packet.reason==='tool_unavailable'?'unavailable':
            ['length','context'].includes(packet.reason)?'limit':packet.partial?'partial':undefined;completed=true;break;
        }requestRender();};
      while(true){const {value,done}=await reader.read();if(done)break;buf+=decode.decode(value,{stream:true});let at;while((at=buf.indexOf('\n'))>=0){const line=buf.slice(0,at);buf=buf.slice(at+1);receive(line);}}
      buf+=decode.decode();if(buf.trim())receive(buf);
      if(!completed){void healthUI.emit('FRONTEND_REQUEST_INTERRUPTED');throw Error('Поток ответа прервался.');}
      void healthUI.emit('FRONTEND_STREAM_READY');
    } catch(e) {
      if(controller.signal.aborted){assistant.completion='stopped';}
      else {
        assistant.error=e instanceof TypeError?'Связь с сервером DD прервалась.':e.message||'Сбой генерации.';
        assistant.errorDetail=e.detail;
        assistant.errorType=e.category||'interrupted';
        if(assistant.content&&assistant.errorType==='interrupted')assistant.completion='interrupted';
      }
    } finally{
      clearInterval(timer);
      if(assistant.executionRuns)assistant.executionRuns=assistant.executionRuns.map(run=>run.state==='running'?
        {...run,state:controller.signal.aborted?'cancelled':'error'}:run);
      const connection=state.config?.providers.find(provider=>provider.id===payload.providerId);
      if (connection?.adapter==='llamacpp' && !state.catalogStatus.get(connection.id)?.busy) {
        if (assistant.errorType==='network') {
          state.catalogStatus.set(connection.id,{offline:true,text:'Сервер недоступен.'});
        } else if (assistant.content && state.catalogStatus.get(connection.id)?.offline) {
          state.catalogStatus.set(connection.id,{text:'Подключено'});
        }
        if ($('settingsModal').open) renderProviders();
      }
      const stats=assistant.generationStats;
      const terminal=stats.status==='running';
      assistant.generationStats=cleanGenerationStats({...stats,clientTotalMs:Math.round(performance.now()-responseClocks.get(assistant)),
        calls:stats.calls.map(call=>call.status==='running'?{...call,status:controller.signal.aborted?'cancelled':'failed'}:call),
        status:terminal?(controller.signal.aborted?'cancelled':assistant.error?(assistant.content?'partial':'failed'):
          assistant.completion==='limit'?'paused':'completed'):stats.status,
        reason:terminal?(controller.signal.aborted?'stopped':assistant.errorType||undefined):stats.reason});
      localFolder.closeConsent();
      for (const close of approvals.values()) close();
      settleWork(assistant);
      state.busy=false;state.streamingId=null;state.controller=null;state.status='';c.updatedAt=Date.now();contextWindow.finish();updateSendButton();renderChats();patchStreamingMessage(assistant,false);void saveNow(c.id).catch(()=>{});
      if(controller.signal.aborted&&assistant.task)void refreshTask(c,true);
      void refreshModelMemory();
      if(payload.kind==='ollama')void refreshOllama();
      else if(state.config?.localModels?.some(model=>model.id===payload.providerId))void loadModes();
    }
  }
  function editUser(index) {
    if (state.busy) { toast('Сначала остановите генерацию.'); return; }
    const message = getChat()?.messages[index];
    if (message?.role!=='user') return;
    $('editForm').dataset.id = message.id;
    $('editText').value = message.content;
    $('editModal').showModal();
    $('editText').focus();
  }
  async function copy(text){try{await navigator.clipboard.writeText(text);toast('Скопировано.');}catch{toast('Не удалось скопировать текст.');}}
  const extensionSettings=createExtensionsUI($('extensionsPane'),{
    toast,context:()=>({models:currentModel(),chat:state.chatId,project:workspace.context().projectId})
  });
  const personalMemory=personalMemoryUI($('memoryPane'),{api,jsonOpts,toast,
    context:()=>({chatId:savedChatId(),projectId:workspace.context().projectId,temporary:getChat()?.temporary===true})});
  const imageSetup=imageSettingsUI($('imageSettingsPane'),{api,jsonOpts,onSaved:data=>{
    if(state.config)state.config.images={provider:data.provider,ratio:data.ratio};
  }});
  const skillsSetup=agentSkillsUI($('skillsPane'),{api,jsonOpts});
  async function refreshToolSettings(){
    const root=$('toolSettingsOverview');
    try{
      const {tools}=await api('/api/tool-settings');
      root.replaceChildren(...tools.map(([title,pane,status])=>{
        const button=document.createElement('button');
        button.className='button secondary';button.type='button';button.onclick=()=>chooseTab(pane);
        const label=document.createElement('strong'), detail=document.createElement('small');
        label.textContent=title;detail.textContent=status;
        button.append(label,detail);
        return button;
      }));
    }catch(error){root.textContent=error.message;}
  }
  async function refreshExecution(enabled){
    const form=$('executionSettings'), status=$('executionStatus');
    if(form.inert)return;
    form.inert=true;
    status.textContent='Проверяю локальную среду…';
    try{
      const data=await api('/api/execution',typeof enabled==='boolean'?jsonOpts('PUT',{enabled}):undefined);
      form.elements.enabled.checked=data.enabled;
      status.textContent=data.python==='ready'?(data.enabled?'Python готов к исполнению.':'Python доступен. Для работы включите разрешение.'):
        'Python недоступен. Проверьте Docker Desktop и образ DD Execution.';
    }catch(error){status.textContent=error.message;}
    finally{form.inert=false;}
  }
  $('executionSettings').onsubmit=event=>{event.preventDefault();void refreshExecution(event.currentTarget.elements.enabled.checked);};
  $('executionCheck').onclick=()=>void refreshExecution();
  function openSettings(tab='general'){closePopups();const d=$('settingsModal');if(!d.open)d.showModal();chooseTab(tab);fillSettings();}
  function chooseTab(tab){if(tab!=='extensions'&&!$('extensionsPane').closest('[data-pane]').classList.contains('hidden')&&!extensionSettings.canLeave())return;
    if(tab==='extensions'){void extensionSettings.refresh();void refreshToolSettings();}
    if(tab==='execution')void refreshExecution();
    if(tab==='memory')void personalMemory.refresh();
    if(tab==='images')void imageSetup.refresh();
    if(tab==='skills')void skillsSetup.refresh();
    document.querySelectorAll('[data-tab]').forEach(el=>el.classList.toggle('active',el.dataset.tab===tab));document.querySelectorAll('[data-pane]').forEach(el=>el.classList.toggle('hidden',el.dataset.pane!==tab));if(tab==='presets')renderPresetCatalog();}
  function fillSettings(){const cfg=state.config;if(!cfg)return; $('answerDepth').value=cfg.answerDepth||'balanced';
    $('generationStatsMode').value=generationMode();
    $('systemPrompt').value=cfg.systemPrompt||'';$('ollamaUrl').value=cfg.ollamaUrl||'';
    const s=cfg.search||{}; $('searchEnabled').checked=!!s.enabled;$('searchReadPages').checked=s.readPages!==false; $('searchAdapter').value=s.adapter||'searxng';$('searchUrl').value=s.url||'';$('searchMax').value=s.maxResults||5;$('searchQueriesMax').value=s.maxQueries??3;
    $('searchLanguage').value=s.language||'all';$('searchQueryParam').value=s.queryParam||'q';$('searchResultsPath').value=s.resultsPath||'results';
    $('searchTitleField').value=s.titleField||'title';$('searchUrlField').value=s.urlField||'url';$('searchSnippetField').value=s.snippetField||'snippet';
    $('genericFields').classList.toggle('hidden',$('searchAdapter').value!=='generic');renderProviders();
  }
  function renderProviders(){const root=$('providerList');
    const active=root.contains(document.activeElement)?document.activeElement.dataset.providerAction:null;
    root.replaceChildren();const providers=state.config?.providers||[];
    if(!providers.length){const empty=document.createElement('p');empty.className='help';empty.textContent='Пока нет добавленных API-провайдеров.';root.append(empty);return;}
    for(const p of providers){const box=document.createElement('div');box.className='provider-card';
      const total=new Set([...(p.models||[]),...(p.catalog||[]).map(model=>model.id)]).size;
      const status=state.catalogStatus.get(p.id), llama=p.adapter==='llamacpp';
      box.innerHTML=`<div class="provider-header"><div class="provider-title">${esc(providerLabel(p))}</div><span class="section-overline">${p.hasKey?'Ключ сохранён':'Без ключа'}</span></div>
        <div class="provider-meta">${esc(p.baseUrl)} · моделей ${total}</div>
        ${p.catalogScope==='public'?'<p class="help">Публичный каталог. Доступность по ключу проверяется при запросе.</p>':''}
        <div class="horizontal-actions"></div>${status||llama?`<p class="inline-status" role="status">${esc(status?.text||'Подключение ещё не проверено.')}</p>`:''}`;
      root.append(box);
      const actions=box.querySelector('.horizontal-actions');
      const make=(name,fn,cls='secondary')=>{
        const button=document.createElement('button');
        button.className='button small '+cls;
        button.textContent=name;
        button.dataset.providerAction=p.id+' '+name;
        button.setAttribute('aria-disabled',String(!!status?.busy));
        button.onclick=()=>{if(!status?.busy)fn();};
        actions.append(button);
        if(active===button.dataset.providerAction)button.focus({preventScroll:true});
      };
      make('Изменить',()=>editProvider(p.id));
      if(llama)make('Проверить подключение',()=>void refreshApiModels(p.id,true));
      make(llama?'Обновить модели':'Получить модели',()=>void refreshApiModels(p.id));
      make('Удалить',()=>void removeProvider(p.id),'secondary danger');
    }
  }
  const llamaDefaultUrl='http://127.0.0.1:8080/v1';
  function syncProviderForm() {
    const protocol=$('providerAdapter').value, llama=protocol==='llamacpp';
    const suggested={polza:'https://polza.ai/api/v1',anthropic:'https://api.anthropic.com/v1',gemini:'https://generativelanguage.googleapis.com/v1beta',ollama:'http://127.0.0.1:11434',llamacpp:llamaDefaultUrl};
    $('providerUrl').placeholder=suggested[protocol]||'https://api.openai.com/v1';
    $('providerModelsRow').classList.toggle('hidden',llama);
    $('llamaCatalogHelp').classList.toggle('hidden',!llama);
    for (const id of ['providerSystemRole','providerModeParam','providerModes']) {
      $(id).closest('label').classList.toggle('hidden',llama);
    }
  }
  function editProvider(id=null, adapter='openai'){const p=state.config.providers.find(x=>x.id===id);
    const llama=(p?.adapter||adapter)==='llamacpp';
    $('providerForm').classList.remove('hidden');$('providerFormHeading').textContent=p?'Изменение провайдера':llama?'Подключение llama.cpp':'Новый API-провайдер';
    $('providerId').value=p?.id||'';$('providerName').value=p?.name||(llama?'llama.cpp':'');$('providerUrl').value=p?.baseUrl||(llama?llamaDefaultUrl:'');$('providerKey').value='';$('providerKey').placeholder=p?.hasKey?'Ключ сохранён':'Введите API-ключ';
    $('providerKeyHint').textContent=p?.hasKey?'Сохранённый ключ действует для прежнего адреса и формата API.':'';
    $('providerKeyHint').classList.toggle('hidden',!p?.hasKey);
    $('providerClearKeyRow').classList.toggle('hidden',!p?.hasKey);$('providerClearKey').checked=false;$('providerKey').disabled=false;
    $('providerAdapter').value=p?.adapter||adapter;$('providerSystemRole').value=p?.systemRole||'system';
    $('providerModels').value=(p?.models||[]).join(', ');$('providerModeParam').value=p?.modeParam||'auto';$('providerModes').value=p?.modeOverrides||'';
    $('providerOverrides').value=p?.modelOverrides && Object.keys(p.modelOverrides).length?JSON.stringify(p.modelOverrides,null,2):'';
    $('providerTimeout').value=p?.timeoutSeconds||300;
    syncProviderForm();
    $(llama?'providerUrl':'providerName').focus();
  }
  async function removeProvider(id){const p=state.config.providers.find(x=>x.id===id);if(!p||!confirm(`Удалить провайдера «${p.name}»?`))return;
    try{state.config=await api('/api/providers/'+encodeURIComponent(id),{method:'DELETE'});renderProviders();renderModels();toast('Провайдер удалён.');}catch(e){toast(e.message);}
  }
  function showChatSearch(){const d=$('searchModal');d.showModal();$('searchChatsInput').value='';drawSearchResults();$('searchChatsInput').focus();}
  function drawSearchResults(){const q=$('searchChatsInput').value.trim().toLowerCase(),root=$('searchResults');root.replaceChildren();
    const found=state.chats.filter(c=>!c.temporary&&(!q||(c.title||'').toLowerCase().includes(q)||c.messages.some(m=>m.content?.toLowerCase().includes(q))))
      .sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0)).slice(0,45);
    if(!found.length){const el=document.createElement('p');el.className='chat-empty';el.textContent='Совпадений нет.';root.append(el);}
    for(const c of found){const b=document.createElement('button');b.className='search-result';const name=document.createElement('strong');name.textContent=c.title||'Новый чат';
      const sample=document.createElement('small');sample.textContent=(c.messages.find(m=>m.content?.toLowerCase().includes(q))?.content||c.messages.at(-1)?.content||'Пустой диалог').slice(0,200);
      b.append(name,sample);b.onclick=()=>{$('searchModal').close();chooseChat(c.id);};root.append(b);
    }
  }
  async function init(){updateTheme();updateMascot();updateSidebar();
    try{
      const [cfg,history]=await Promise.all([api('/api/config'),api('/api/chats')]);state.config=cfg;state.chats=history.chats||[];
      historyWarning=history.storageWarning||'';
      if(historyWarning)toast(historyWarning);
      historySaving.load(history.revisions||{});
      updateSearchButton();
      // Миграция переписок предыдущей двухфайловой версии без потери старых чатов.
      if(history.canImportLegacy && !state.chats.length) {
        const old=JSON.parse(localStorage.getItem('ai-chat-lite-chats-v1')||'[]');
        if(Array.isArray(old)&&old.length) {
          state.chats=old.map(c=>({...c,messages:(c.messages||[]).map(m=>({...m,id:m.id||newId(),attachments:[]}))}));
          for (const chat of state.chats) historySaving.mark(chat.id);
          try {await persistChats();toast('Переписки из предыдущей версии импортированы.');}
          catch {} // Keep the original localStorage for a later attempt.
        }
      }
      const legacySearchMode = localStorage.getItem('aether-search-mode');
      for (const chat of state.chats) {
        if (!chat.searchMode) chat.searchMode=['on','off'].includes(legacySearchMode)?legacySearchMode:'auto';
        for(const message of chat.messages||[])if(message.role==='assistant'&&message.generationStats?.status==='running'){
          message.completion='interrupted';
          message.generationStats=cleanGenerationStats({...message.generationStats,status:message.content?'partial':'failed',
            reason:'interrupted',calls:(message.generationStats.calls||[]).map(call=>call.status==='running'?{...call,status:'failed'}:call)});
          settleWork(message);
        }
      }
      historyReady=true;
      const latest=state.chats.reduce((first,chat)=>!first||(chat.updatedAt||0)>(first.updatedAt||0)?chat:first,null);
      state.chatId=latest?.id||null;
      state.selected=getChat()?.selection||null;
      state.searchMode=displayMode(getChat()?.searchMode);
      renderChats();renderConversation();updateSearchButton();
      await refreshOllama();
      renderEverything();
      for (const p of state.config.providers) if (p.adapter==='llamacpp') void refreshApiModels(p.id);
      workspace.chatChanged();
      localFolder.chatChanged();
      void loadModes();
      void refreshTask(getChat());
      const layout=localStorage.getItem('dd-context-layout')||(priorContext?'open':'hidden');
      if (!compactLayout.matches) {
        if (layout==='rail') setContext('',{rail:true,restoreFocus:false});
        else if (layout==='open') setContext(contextView,{restoreFocus:false});
      }
    }catch(e){toast('Ошибка запуска: '+e.message);$('currentModelLabel').textContent='Нет подключения к серверу';}
  }
  // Боковые панели, меню, выбор модели.
  const localModels=localManagerUI({dialog:$('localModelsModal'),isBusy:()=>state.busy,
    onChoose:selection=>void selectModel(selection),
    onCatalog:models=>{if(state.config){state.config.localModels=models;renderModels();contextWindow.schedule({runtime:true});}}});
  const openLocalModels=()=>{closePopups();closeMobile();localModels.open();};
  $('localModelsButton').onclick=openLocalModels;
  $('modelLocalManage').onclick=openLocalModels;
  $('openLocalModelsSettings').onclick=()=>{$('settingsModal').close();openLocalModels();};
  $('openLocalModelsSection').onclick=$('openLocalModelsSettings').onclick;
  $('toggleSidebar').onclick=toggleSidebar;
  $('hideSidebar').onclick=()=>{localStorage.setItem('dd-sidebar-hidden','true');updateSidebar();$('openMobile').focus();};
  $('openMobile').onclick=openMobile;$('closeMobile').onclick=closeMobile;$('mobileShade').onclick=closeMobile;
  compactLayout.addEventListener('change',()=>{closeMobile();updateSidebar();});
  window.addEventListener('resize',scheduleMobileViewport);
  window.visualViewport?.addEventListener('resize',scheduleMobileViewport);
  scheduleMobileViewport();
  $('newChat').onclick=()=>createChat();$('newTemporaryChat').onclick=()=>createChat(true);$('focusSearch').onclick=showChatSearch;
  $('renameChatForm').onsubmit=event=>{
    event.preventDefault();
    const name=$('renameChatInput').value.trim(), chat=state.chats.find(item=>item.id===event.currentTarget.dataset.id);
    if (!chat||!name||state.busy) return;
    chat.title=name;chat.updatedAt=Date.now();
    $('renameChatModal').close();renderChats();queueSave(chat.id);
    $('chatList').querySelector('button[aria-current]')?.focus();
  };
  $('modelTrigger').onclick=()=>togglePopup('modelPopup');
  $('modelMemoryButton').onclick=changeModelMemory;
  window.addEventListener('focus',()=>void refreshModelMemory());
  setInterval(()=>{if(!document.hidden&&!state.busy)void refreshModelMemory();},5000);
  $('thinkingTrigger').onclick=()=>togglePopup('thinkingPopup');
  $('composerTrigger').onclick=()=>togglePopup('composerPopup');
  $('contextMeterButton').onclick=()=>{togglePopup('contextMeterPanel');contextWindow.render();};
  $('infoButton').onclick=()=>setContext(contextMode?'':contextView);
  $('workButton').onclick=()=>{
    workResponseId=null;
    setContext(contextMode==='work'?'':'work');
  };
  $('workspaceButton').onclick=()=>setContext(['workspace','folder'].includes(contextMode)?'':'workspace');
  $('workTab').onclick=()=>setContext('work');
  $('infoTab').onclick=$('overviewTab').onclick=()=>setContext('info');
  $('artifactTab').onclick=()=>setContext('artifact');
  $('workResponse').onchange=event=>{workResponseId=event.target.value;renderWorkPanel();};
  $('sidebarWorkspace').onclick=$('composerWorkspace').onclick=$('infoWorkspaceLink').onclick=()=>setContext('workspace');
  $('sidebarTools').onclick=$('composerTools').onclick=$('infoToolsLink').onclick=()=>{closeMobile();openSettings('extensions');};
  $('workspaceTab').onclick=()=>setContext('workspace');
  $('localFolderTab').onclick=$('infoFolderLink').onclick=()=>setContext('folder');
  $('connectFolderButton').onclick=()=>{setContext('folder');void localFolder.pick();};
  $('modelSettingsTab').onclick=$('infoContextLink').onclick=()=>setContext('model');
  $('contextClose').onclick=$('contextShade').onclick=()=>setContext('');
  $('contextCollapse').onclick=()=>contextRail?setContext(contextView):setContext('',{rail:true});
  for (const [id,mode] of [['settingsWorkspace','workspace'],['settingsFolder','folder']]) {
    $(id).onclick=()=>{$('settingsModal').close();setContext(mode);};
  }
  resizePanel({handle:$('sidebarResize'),panel:$('sidebar'),property:'--sidebar-width',key:'dabi-sidebar-width',
    start:268,min:210,max:()=>Math.min(370,Math.floor(innerWidth*.29)),side:'left'});
  resizePanel({handle:$('contextResize'),panel:$('contextPanel'),property:'--context-width',key:'dabi-workspace-width',
    start:350,min:292,max:()=>Math.min(610,Math.floor(innerWidth*.36)),side:'right'});
  $('presetModelFilter').oninput=renderPresetCatalog;
  $('presetModel').onchange=()=>{presetTarget=$('presetModel').value;void loadPresetEditor();};
  $('modelFilter').oninput=()=>renderModelOptions(true);
  $('modelManage').onclick=()=>openSettings('providers');
  $('modelProfileManage').onclick=()=>setContext('model');
  $('themeButton').onclick=()=>{state.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';updateTheme();};
  $('themePreference').onchange=event=>{state.theme=event.target.value;updateTheme();};
  $('accentPreference').onchange=event=>{accent=event.target.value;localStorage.setItem('dd-accent',accent);updateTheme();};
  osTheme.addEventListener('change',()=>{if(state.theme==='system')updateTheme();});
  for (const [id,key] of [['mascotVisible','visible'],['mascotMotion','motion'],['mascotSize','size'],['mascotQuotes','quotes']]) {
    $(id).onchange=({target})=>{
      mascotPreferences[key]=target.type==='checkbox'?target.checked:target.value;
      localStorage.setItem('dd-mascot',JSON.stringify(mascotPreferences));
      updateMascot();renderConversation();
    };
  }
  $('settingsButton').onclick=()=>{closeMobile();openSettings();};$('settingsClose').onclick=()=>{if(extensionSettings.canLeave())$('settingsModal').close();};
  $('settingsModal').addEventListener('cancel',event=>{if(!extensionSettings.canLeave())event.preventDefault();});
  $('settingsTabs').onclick=e=>{const b=e.target.closest('[data-tab]');if(b)chooseTab(b.dataset.tab);};
  $('settingsModal').addEventListener('click',e=>{if(e.target===$('settingsModal'))$('settingsModal').close();});
  $('searchModal').addEventListener('click',e=>{if(e.target===$('searchModal'))$('searchModal').close();});
  function prepareImageCommand(command) {
    closePopups();
    const input=$('messageInput');
    input.value=command;
    resizeInput();
    input.focus();
  }
  $('composerImage').onclick=()=>{
    if(!state.config?.images?.provider||state.config.images.provider==='off')openSettings('images');
    else prepareImageCommand('/image ');
  };
  $('searchClose').onclick=()=>$('searchModal').close();$('searchChatsInput').oninput=drawSearchResults;
  $('editCancel').onclick=$('editDismiss').onclick=()=>$('editModal').close();
  $('editForm').onsubmit=event=>{
    event.preventDefault();
    void sendMessage({edit:{id:event.currentTarget.dataset.id,text:$('editText').value.trim()}});
  };
  document.addEventListener('click',e=>{if(!e.composedPath().some(node=>node instanceof Element&&node.classList.contains('popover-anchor')))closePopups();});
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !document.querySelector('dialog[open]')){
      if(Object.keys(popupTriggers).some(id=>!$(id).classList.contains('hidden')))closePopups(true);
      else if($('sidebar').classList.contains('mobile-open'))closeMobile();
      else if(contextMode||contextRail)setContext('');
    }
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();showChatSearch();}
    if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='o'){e.preventDefault();createChat();}
  });
  $('suggestions').onclick=e=>{const b=e.target.closest('[data-suggestion]');if(!b)return;$('messageInput').value=b.dataset.suggestion;resizeInput();$('messageInput').focus();};
  $('messageInput').oninput=resizeInput;
  $('messageInput').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();void sendMessage();}});
  $('sendButton').onclick=()=>state.busy ? state.controller?.abort() : void sendMessage();
  $('webSwitch').onclick=()=>{
    if (!state.config?.search?.enabled || !(state.config.search.maxQueries>0)) {openSettings('search');return;}
    state.searchMode=state.searchMode==='off'?'auto':'off';
    updateSearchButton();
    const chat=getChat();
    if(chat){chat.searchMode=state.searchMode;queueSave(chat.id);}
  };
  $('attachButton').onclick=()=>{closePopups(true);$('fileInput').click();};
  $('fileInput').onchange=e=>{void addFiles(e.target.files);e.target.value='';};
  $('messageInput').addEventListener('paste',e=>{const files=[...e.clipboardData?.files||[]];if(files.length)void addFiles(files);});
  for(const event of ['dragenter','dragover'])$('composer').addEventListener(event,e=>{e.preventDefault();$('composer').classList.add('drag-over');});
  $('composer').addEventListener('dragleave',e=>{if(!$('composer').contains(e.relatedTarget))$('composer').classList.remove('drag-over');});
  $('composer').addEventListener('drop',e=>{e.preventDefault();$('composer').classList.remove('drag-over');void addFiles(e.dataTransfer.files);});
  $('conversation').addEventListener('toggle',event=>{
    const detail=event.target, article=detail.closest('[data-id]');
    const id=detail.dataset.keep||detail.dataset.workDetail;
    if (!article||!id) return;
    if (id==='stats') {if (!detail.hidden) statsExpanded.set(article.dataset.id,detail.open);return;}
    const key=article.dataset.id+':'+id;
    if (detail.open) openDetails.add(key);
    else openDetails.delete(key);
  },true);
  $('conversation').addEventListener('click',e=>{
    const work=e.target.closest('[data-open-work]');
    if (work) {
      workResponseId=work.closest('.message').dataset.id;
      setContext('work');
      return;
    }
    const replaceImage=e.target.closest('[data-image-edit]');
    if(replaceImage){
      selectedImageSource=replaceImage.dataset.imageEdit;
      prepareImageCommand('/image-edit ');
      return;
    }
    const repeatImage=e.target.closest('[data-image-repeat]');
    if(repeatImage){
      const figure=repeatImage.closest('[data-id]');
      const chat=getChat();
      const index=chat?.messages.findIndex(message=>message.id===figure?.dataset.id);
      if(index>=0){
        const request=chat.messages.slice(0,index).findLast(message=>message.role==='user');
        const prompt=request?.content.replace(/^\/image(?:-edit|-agent)?\s*/u,'')||'';
        prepareImageCommand('/image '+prompt);
      }
      return;
    }
    const media=e.target.closest('.media-open');
    if (media) {
      const viewer=$('imageViewer'), image=viewer.querySelector('img');
      image.alt=media.querySelector('img').alt;
      image.referrerPolicy='no-referrer';
      image.src=media.dataset.mediaSrc;
      viewer.querySelector('figcaption').textContent=image.alt;
      const original=viewer.querySelector('.image-origin');
      original.hidden=!media.dataset.mediaSource;
      if (media.dataset.mediaSource) original.href=media.dataset.mediaSource;
      else original.removeAttribute('href');
      viewer.showModal();
      return;
    }
    const file=e.target.closest('.download-text-file');if(file){
      const name=file.dataset.name;
      const content=JSON.parse(decodeURIComponent(file.dataset.content));
      const url=URL.createObjectURL(new Blob([content],{type:'application/octet-stream'}));
      const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1200);return;
    }
    const code=e.target.closest('.copy-code');if(code){const text=code.closest('.code-block')?.querySelector('code')?.textContent||'';void copy(text);return;}
    const b=e.target.closest('[data-act]');
    if(!b){
      const article=e.target.closest('.message');
      if(article && !e.target.closest('a, button, summary') && matchMedia('(hover: none)').matches && getSelection()?.isCollapsed){
        const earlier=$('conversation').querySelector('.show-actions');
        if(earlier!==article)earlier?.classList.remove('show-actions');
        article.classList.toggle('show-actions');
      }
      return;
    }
    const index=Number(b.dataset.index),m=getChat()?.messages[index];if(!m)return;
    if(b.dataset.act==='copy')void copy(m.content);
    else if(b.dataset.act==='retry')void sendMessage({retryIndex:index});
    else if(b.dataset.act==='edit')editUser(index);
    else if(b.dataset.act==='resume-task')void sendMessage({resumeIndex:index});
    else if(b.dataset.act==='continue-answer')void sendMessage({continueAnswer:true});
  });
  // Настройки и провайдеры.
  $('saveGeneral').onclick=async()=>{try{
    const previous=generationMode();
    state.config=await api('/api/preferences',jsonOpts('PUT',{systemPrompt:$('systemPrompt').value,answerDepth:$('answerDepth').value,
      generationStatsMode:$('generationStatsMode').value}));
    if (generationMode()!==previous) {statsExpanded.clear();renderConversation();}
    toast('Настройки сохранены.');
  }catch(e){toast(e.message);}};
  $('saveOllama').onclick=async()=>{try{state.config=await api('/api/ollama',jsonOpts('PUT',{url:$('ollamaUrl').value}));await refreshOllama(true);toast('Адрес Ollama сохранён.');}catch(e){toast(e.message);}};
  $('refreshOllama').onclick=()=>void refreshOllama(true);
  $('llamaProviderAdd').onclick=()=>editProvider(null,'llamacpp');
  $('providerClearKey').onchange=()=>{$('providerKey').disabled=$('providerClearKey').checked;};
  $('providerAdd').onclick=()=>editProvider();$('providerCancel').onclick=()=>$('providerForm').classList.add('hidden');
  $('providerAdapter').onchange=()=>{
    const previous=$('providerUrl').placeholder;
    syncProviderForm();
    if(!$('providerUrl').value||$('providerUrl').value===previous)$('providerUrl').value=$('providerUrl').placeholder;
  };
  $('providerForm').onsubmit=async e=>{e.preventDefault();try{
    let modelOverrides;
    try{modelOverrides=$('providerOverrides').value.trim()?JSON.parse($('providerOverrides').value):{};}
    catch{throw Error('Проверьте JSON переопределений моделей.');}
    state.config=await api('/api/providers',jsonOpts('POST',{id:$('providerId').value||undefined,name:$('providerName').value,baseUrl:$('providerUrl').value,
      apiKey:$('providerKey').value,clearApiKey:$('providerClearKey').checked,models:$('providerModels').value,modeParam:$('providerModeParam').value,modeOverrides:$('providerModes').value,
      adapter:$('providerAdapter').value,systemRole:$('providerSystemRole').value,modelOverrides,timeoutSeconds:Number($('providerTimeout').value)}));
    const current=state.config.providers.find(p=>p.id===$('providerId').value)||state.config.providers.at(-1);
    if(current&&state.config.providerAccessChanged){
      state.catalogStatus.delete(current.id);
      if(state.selected?.providerId===current.id){
        infoRevision++;
        state.modelInfo=null;
      }
    }
    renderProviders();renderModels();
    if(state.config.credentialCleared){
      editProvider(current.id);
      const hint=$('providerKeyHint');
      hint.textContent='Подключение сохранено без прежнего ключа. Если новый адрес или формат API требует авторизации, введите ключ.';
      hint.classList.remove('hidden');
      $('providerKey').focus();
      return;
    }
    $('providerForm').classList.add('hidden');toast('Подключение сохранено.');
    if(current&&(current.adapter==='llamacpp'||!current.models.length&&!current.catalog?.length))void refreshApiModels(current.id);
    else if (current?.id===state.selected?.providerId)void loadModes();
  }catch(e){toast(e.message);}};
  $('searchAdapter').onchange=()=>$('genericFields').classList.toggle('hidden',$('searchAdapter').value!=='generic');
  $('testSearch').onclick=async()=>{const t=$('searchTestStatus');t.textContent='Проверяем поиск и чтение страниц…';try{const result=await api('/api/search-test?read=1');const p=result.pageCheck;const info=p? (p.status==='read'?`Извлечён текст страницы (${p.textLength} символов).`:`Чтение не удалось (${p.status}): ${p.error||'нет подробностей'}. URL: ${p.url}`):'Для проверки чтения не найдено ссылок.';t.textContent=result.error?result.error.message+' · '+result.error.code:`Поиск: ${result.count} ссылок. ${info}`;}catch(e){t.textContent='Ошибка: '+e.message;}finally{void healthUI.refresh();}};
  $('saveSearch').onclick=async()=>{const search={enabled:$('searchEnabled').checked,readPages:$('searchReadPages').checked,adapter:$('searchAdapter').value,url:$('searchUrl').value,language:$('searchLanguage').value,maxResults:Number($('searchMax').value),maxQueries:Number($('searchQueriesMax').value),
      queryParam:$('searchQueryParam').value,resultsPath:$('searchResultsPath').value,titleField:$('searchTitleField').value,urlField:$('searchUrlField').value,snippetField:$('searchSnippetField').value};
    try{state.config=await api('/api/preferences',jsonOpts('PUT',{search}));updateSearchButton();toast('Настройки поиска сохранены.');}catch(e){toast(e.message);}
  };
  $('exportChats').onclick=()=>{const file=new Blob([JSON.stringify({version:2,chats:state.chats.filter(chat=>!chat.temporary)},null,2)],{type:'application/json'}),url=URL.createObjectURL(file);
    const a=document.createElement('a');a.href=url;a.download='aether-chats-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  $('importChats').onclick=()=>$('importInput').click();
  $('importInput').onchange=async e=>{const f=e.target.files?.[0];if(!f)return;try{const data=JSON.parse(await f.text()),imported=Array.isArray(data)?data:data.chats;
    if(!Array.isArray(imported)||!imported.every(c=>c.id&&Array.isArray(c.messages)))throw Error('Файл не содержит корректной истории чатов.');
    if(!confirm(`Импортировать ${imported.length} чатов? Существующие диалоги сохранятся.`))return;
    const ids=new Set(state.chats.map(c=>c.id)), importedIds=[];
    for(const c of imported){const copy={...c,id:ids.has(c.id)?newId():c.id};state.chats.push(copy);ids.add(copy.id);importedIds.push(copy.id);historySaving.mark(copy.id);}
    await persistChats(importedIds);renderEverything();toast('Чаты импортированы.');
  }catch(error){toast(error.message);}finally{e.target.value='';}};
  updateSearchButton();updateSendButton();void init();
})();
