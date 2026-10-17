"""Derive review artifacts on stdout. No filesystem mutations or HTML execution."""
import json, re, sys, html
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(__file__).parent
P = 'projects/933143542166263142/screens/'
ORIGINAL = {
 '56ee1707da574ef894916e0c41cb9e51':'shell',
 '5dd46fc9aeaf4c1b8296a782163f52b4':'organization-switcher',
 '31cf40a88063478583b8063f78d5694c':'project-switcher',
 '697292073a9b4e45acad51c5090524e3':'project-hub',
 '4fed17af530f4e899a76d5de5d5910f7':'project-overview',
 'fcd50070ba2c493ea4804779461d702d':'site-management',
 '5c3d9b2c34084038bd7b704dd074247c':'space-management',
 '55434780443a4991890f936bc704e50c':'space-overview',
 '1677ec2b21ab4fd4b0f515b45758fb12':'space-content',
 '1f3ef54bcad747e49515014e99126178':'space-permissions',
 '9854fa27f87247a78b7270dc28a7bde1':'space-settings',
 '1bfebb39ecba44d7bc775b4dd6c84205':'documents',
 '2a1a373c9e1b44b6a5c595b7ebe21bdc':'document-editor',
 '6900c86db5844de8b8cdb1733d62e811':'faq-management',
 '6681271829fc49e1928348d21e584d1f':'faq-editor',
 '3c69102a26c54bd584045968be2607ee':'api-management',
 'a5635439bd57441fb194c39d5ad9f2ee':'api-overview',
 'cc3cd3e53c9c41ab983bd28ed1e18808':'api-operations',
 '088cfe64c9ec4760aa6844b7f1588837':'site-overview',
 'd18c7d80e9c74d07ad99bc225d035849':'site-sources',
 '86c772520df9411da6105aced3355644':'site-navigation',
 '10b42562c1a24b8dbde7d8efa92b3d7d':'site-theme',
 '7258e35a7f6646f1940bd28be9355d5b':'site-access',
 '2525022b538e46b8a9df2f23623f71f3':'site-history',
 'e41b45ff97e440a9b20b53388aa851a3':'site-settings',
}
PATTERNS = [
 ('responsive','Responsive & Shared'), ('space-settings','Space Detail / Settings'),
 ('project-hub','Project Hub'), ('project-hub','组织级项目中心'), ('project-overview','Project Overview'), ('project-overview','Project Dashboard'),
 ('space-management','Knowledge Space Management'),
 ('faq-management','FAQ Management'), ('faq-editor','FAQ Editor'),
 ('api-management','API Definition Management'), ('api-overview','API Definition Detail'),
 ('api-overview','API Definition / Overview'), ('api-operations','API Definition / Operations'),
 ('api-schemas','API Definition / Schemas'), ('api-security','API Definition / Security'),
 ('api-revisions','API Definition / Revisions'), ('api-settings','API Definition / Settings'),
 ('snippet-editor','Reusable Content Editor'), ('snippets','Reusable Content'),
 ('assets','Asset Library'), ('versions','Product Versions'),
 ('project-search','Project Search'), ('analytics','Access Analytics'), ('governance','Knowledge Governance'),
 ('members','Members & Permissions'), ('project-settings','Project Settings'), ('organization','Organization Administration'),
 ('preview','Site Preview & Resolution'), ('publication','Publication Detail & Activate'), ('rollback','Publication Rollback'),
 ('revision-review','Revision Review & Compare'), ('editor-conflict','Editor Recovery & Conflict'),
 ('onboarding','First-time Onboarding'), ('reader-article','Help Center Article'),
 ('reader-home','Help Center Home'), ('reader-faq','Help Center FAQ'), ('reader-search','Reader Search'),
 ('developer','Developer Portal API Reference'), ('internal','Internal Knowledge Site'),
 ('site-sources','Site Detail / Content Sources'), ('site-overview','Site Detail / Overview'),
 ('site-access','Site Detail / Access & Authentication'), ('site-access','Site Detail / Access'),
]
LABELS = {
 'shell':('入口与空间','统一 Project Shell'), 'project-hub':('入口与空间','组织项目中心'),
 'organization-switcher':('入口与空间','组织切换浮层'), 'project-switcher':('入口与空间','项目切换浮层'),
 'project-overview':('入口与空间','项目总览'), 'space-management':('入口与空间','知识空间管理'),
 'space-overview':('入口与空间','空间概览'), 'space-content':('入口与空间','空间内容结构'),
 'space-permissions':('入口与空间','空间权限'), 'space-settings':('入口与空间','空间设置'),
 'documents':('内容与编校','文档管理'), 'document-editor':('内容与编校','文档编辑器'),
 'faq-management':('内容与编校','FAQ 管理'), 'faq-editor':('内容与编校','FAQ 编辑器'),
 'snippets':('内容与编校','复用内容'), 'snippet-editor':('内容与编校','复用内容编辑器'),
 'assets':('内容与编校','素材库与选择器'), 'revision-review':('内容与编校','修订审阅与差异'),
 'editor-conflict':('内容与编校','保存恢复与并发冲突'),
 'api-management':('API 契约','API 定义管理'), 'api-overview':('API 契约','API 定义概览'),
 'api-operations':('API 契约','接口阅读'), 'api-schemas':('API 契约','数据模型'),
 'api-security':('API 契约','安全方案'), 'api-revisions':('API 契约','修订与验证'),
 'api-settings':('API 契约','设置与导入'),
 'site-management':('站点与发布','发布站点管理'), 'site-overview':('站点与发布','站点概览'),
 'site-sources':('站点与发布','内容来源'), 'site-navigation':('站点与发布','站点导航'),
 'site-theme':('站点与发布','站点主题'), 'site-access':('站点与发布','访问与鉴权'),
 'site-history':('站点与发布','发布记录'), 'site-settings':('站点与发布','站点设置'),
 'preview':('站点与发布','草稿预览与解析'), 'publication':('站点与发布','发布详情与激活'),
 'rollback':('站点与发布','历史发布回滚'),
 'reader-home':('读者端','帮助中心首页'), 'reader-article':('读者端','文档阅读'),
 'reader-faq':('读者端','FAQ 阅读'), 'reader-search':('读者端','站内搜索'),
 'developer':('读者端','开发者 API Reference'), 'internal':('读者端','内部知识站与认证状态'),
 'versions':('运营与管理','产品版本'), 'project-search':('运营与管理','管理端搜索'),
 'analytics':('运营与管理','访问分析'), 'governance':('运营与管理','内容治理'),
 'members':('运营与管理','项目成员与权限'), 'project-settings':('运营与管理','项目设置'),
 'organization':('运营与管理','组织管理与身份集成'), 'onboarding':('引导与状态','首次使用引导'),
 'responsive':('引导与状态','响应式与共享交互状态'),
}

def feature(s):
    ident = s.get('id') or s.get('name','').split('/')[-1]
    if ident in ORIGINAL: return ORIGINAL[ident]
    title = s.get('title','').lower()
    for k, pat in PATTERNS:
        if pat.lower() in title: return k
    return None

# Human-facing, explicit corrections are part of the candidate; screenshots are not implementation contracts.
CORRECTIONS = {
 'organization-switcher':'“空间”改组织；删除计费/席位标签；组织切换进入目标组织项目中心。',
 'project-switcher':'“工作空间”改项目；按钮不折行；未保存内容先确认离开。',
 'project-overview':'Developer受众改Partner；API待办改查看验证，不能走编校审核。',
 'api-overview':'删除运行/全网/架构约束措辞，统一为当前激活Publication。',
 'api-management':'去内部API ID；导入按钮不换行；表格可滚动访问第5行。',
 'api-settings':'预解析阻断可用快照；保留失败记录/无效Revision，不改历史或当前激活。',
 'revision-review':'新增生效改新增内容；批准后可供后续解析，不写永久准入；TopBar截断长面包屑。',
 'editor-conflict':'删除任何选择都不丢失的保证；重载需明确丢弃确认。本地缓存不是第二个WorkingCopy实体。',
 'faq-management':'删除内部FAQ ID和Reviewed产品标题。',
 'faq-editor':'Bubble/Slash按上下文出现；删除内部编辑格式解释。',
 'document-editor':'隐藏AI/协作占位；Audience枚举、Collection移除、上下文工具按既有纠正执行。',
 'documents':'分页示例与实际显示行数一致；复用canonical Shell。',
 'site-theme':'桌面预览使用独立固定视口缩放，避免把正文挤成窄列。',
 'site-history':'运行状态措辞统一为当前激活Publication；历史数据与新草稿区分。',
 'site-settings':'移除技术导出/全网生效措辞，设置修改仅进入Draft。',
 'site-sources':'排除项是尚无已批准修订，不能因有WorkingCopy而排除已有批准修订；136是草稿预览可用。',
 'site-access':'匿名可读分类范围交人工确认；Audience不替代鉴权。',
 'project-search':'草稿搜索是待确认提案；所属空间筛选只用于Document。',
 'members':'Publisher角色/动作授权待确认；补齐Viewer只读行。',
 'snippets':'依赖固定时机待人工确认；升级仅更新消费者草稿。',
 'snippet-editor':'草稿标签不写待审核；去除内部实现信息。',
 'assets':'素材版本/AltText归属待确认；不展示后台线程/hash。',
 'versions':'默认值只影响后续创建；不修改Site或既有内容。',
 'reader-home':'删除样例内部编号；正文API/配额内容不构成DocFabric能力合同。',
 'reader-article':'支持入口为外部配置链接，不默认引入咨询工单。',
 'reader-faq':'正文为虚构AirPLM内容；真实站点由Publication内容决定。',
 'space-management':'选中状态不用宽徽标挤压名称。',
 'preview':'#24是审核中不可变修订；当前激活不变，旧统计标上次解析，FAQ计数与快照一致。',
 'developer':'API3.1.8与OpenAPI3.1分开；locale代码放query；普通示例不能出现#12新字段。',
 'reader-search':'API控制台改API参考页，按钮不折行；只查当前Publication。',
 'responsive':'六组为静态设计依据；手机版本/语言/目录拥挤时换第二行或菜单，键盘/读屏等待实测。',
 'internal':'去掉OIDC运行指标/自动保存承诺；通用403、组织配置SSO及联系管理员。',
}

all_screens = {}
initial = json.loads((ROOT/'source-index.json').read_text())['screens']
for s in initial:
    ident = s['name'].split('/')[-1]
    all_screens[ident] = dict(s, id=ident, batch='original', feature=feature(s), order=0)
paths = list(ROOT.glob('result-*.json')) + [ROOT/'operations-edit-result.json']
for order, path in enumerate(sorted(paths, key=lambda p:p.stat().st_mtime),1):
    d = json.loads(path.read_text())
    for c in d.get('outputComponents',[]):
        for s in c.get('design',{}).get('screens',[]):
            ident = s.get('id') or s.get('name','').split('/')[-1]
            all_screens[ident] = dict(s, id=ident, name=P+ident, batch=path.stem, feature=feature(s), order=order)

selected = {}
for s in sorted(all_screens.values(), key=lambda s:s['order']):
    if s['feature']: selected[s['feature']] = s['id']
selection_path = ROOT/'selected-candidates.json'
if selection_path.exists():
    explicit = json.loads(selection_path.read_text())['selection']
    for key, ident in explicit.items():
        if ident not in all_screens or all_screens[ident]['feature'] != key:
            raise ValueError('Invalid explicit candidate: '+key+' '+ident)
    selected = explicit
unknown = []
for s in all_screens.values():
    ident = s['id']
    s['selected'] = selected.get(s['feature']) == ident
    shot = next((p for p in [ROOT/(ident+'-full.png'),ROOT/(ident+'.png')] if p.exists()),None)
    s['localScreenshot'] = 'prototypes/2026-10-17/'+shot.name if shot else None
    s['localHtml'] = 'prototypes/2026-10-17/'+ident+'.html' if (ROOT/(ident+'.html')).exists() else None
    s['status'] = ('AUTO_REVIEWED_HUMAN_PENDING' if s['batch']!='original' else 'PRIOR_BASELINE_WITH_CORRECTIONS') if s['selected'] else 'REFERENCE_OR_SUPERSEDED'
    if not s['feature'] and s['batch']!='original': unknown.append({'id':ident,'title':s.get('title')})
    s['label'] = LABELS.get(s['feature'],('参考与历史',s.get('title','Untitled')))[1]
    s['group'] = LABELS.get(s['feature'],('参考与历史',''))[0]
    s['correction'] = CORRECTIONS.get(s['feature'],'')

local_path = ROOT/'local-corrections.json'
local_pages = json.loads(local_path.read_text())['pages'] if local_path.exists() else []
for local in local_pages:
    s = all_screens.get(local['sourceId'])
    if not s or not s['selected']: continue
    s['originalScreenshot'] = s['localScreenshot']
    s['originalHtml'] = s['localHtml']
    s['localScreenshot'] = 'prototypes/2026-10-17/'+local['file']+'.png'
    s['localHtml'] = 'prototypes/2026-10-17/'+local['file']+'.html'
    s['localCorrection'] = True
    s['status'] = 'LOCAL_REVIEWED_HUMAN_PENDING'
    s['correction'] = '本地静态语义修正版已复核；Stitch原图保留对照。相关产品提案仍待人工确认。'
chosen = sorted([s for s in all_screens.values() if s['selected']],key=lambda s:list(LABELS).index(s['feature']))
missing = [{'id':s['id'],'label':s['label']} for s in chosen if not s['localScreenshot'] or not s['localHtml']]
registry = {'project':'projects/933143542166263142','projectUrl':'https://stitch.withgoogle.com/projects/933143542166263142',
 'generatedAt':datetime.now(timezone.utc).isoformat(), 'humanApproval':'PENDING',
 'selectionMode':'explicit reviewed candidates' if selection_path.exists() else 'draft latest candidates awaiting explicit selection',
 'reviewScope':'Screenshots + exported HTML; no product implementation or runtime acceptance',
 'selectedCount':len(chosen),'allVersionCount':len(all_screens),'localCorrectionCount':len(local_pages),'unmapped':unknown,'missingEvidence':missing,
 'screens':[{k:v for k,v in s.items() if k in ['id','name','title','label','group','feature','batch','selected','status','localScreenshot','localHtml','width','height','correction','localCorrection','originalScreenshot','originalHtml']} for s in all_screens.values()]}

lines=['# DocFabric 原型核对索引 — 2026-10-17','',
 f'共 {len(chosen)} 个页面/状态模板，保留 {len(all_screens)} 份 Stitch 来源与修订记录，另有 {len(local_pages)} 份本地静态语义修正版。已完成原型视觉/结构评审，全部等待人工确认；尚未启动功能开发。','',
 '[打开截图核对画廊](review-gallery.html) · [复审结论与强制修正](AUTO-REVIEW-RESULTS.md) · [问题与修正记录](REVIEW-FINDINGS-2026-10-17.md) · [人工核对清单](HUMAN-REVIEW-CHECKLIST.md) · [关键状态验收](STATE-ACCEPTANCE-MATRIX.md)','',
 '[Stitch 项目](https://stitch.withgoogle.com/projects/933143542166263142)；表中 ID 对应完整资源 projects/933143542166263142/screens/{id}。旧稿保留，不以生成时间自动获得人工批准。','',
 '五页批量文案修改遇到Stitch连接错误后，使用本地静态候选修正总览、引导、来源、空间设置与保存冲突。它们是设计参考，未接业务逻辑，也未写回Stitch；表中ID是对应Stitch源ID。请优先核对候选截图，原图仅作追溯。','',
 '既有稿标“既有基线”时，仍须遵守本轮记录与 canonical Shell：尤其隐藏 AI/协作占位、修正分页示例和发布措辞。原始导出 HTML 为不可信设计参考，画廊只加载本地截图，不运行其脚本。','']
for group in dict.fromkeys(s['group'] for s in chosen):
    lines += ['## '+group,'','| 页面 | 选定候选 ID | 证据 | 状态 |','|---|---|---|---|']
    for s in chosen:
        if s['group']!=group: continue
        state='本地语义修正版，待人工' if s.get('localCorrection') else ('自动评审候选，待人工' if s['batch']!='original' else '既有基线，按修正记录核对')
        shot=f"[候选截图]({s['localScreenshot']})" if s['localScreenshot'] else '截图缺失'
        if s.get('localCorrection'): shot += f" · [Stitch原图]({s['originalScreenshot']})"
        if s['correction']: state += '；含明确修正'
        lines.append(f"| {s['label']} | `{s['id']}` | {shot} | {state} |")
    lines.append('')
lines += ['## 结论边界','',
 '本轮不证明真实键盘路径、焦点锁定、权限隔离、并发保存、构建激活与回滚行为已实现。它们列入后续实现验收。样例数字不是线上指标；引用固定时机、素材版本、默认角色矩阵、公开受众及归档行为仍需人工确认。','',
 '引用聊天只返回最近五轮且有截断；本轮以其可见决策、仓库规划和实际 Stitch 稿补全 V1 主页面。Phase 9 的 AI/实时协同等不纳入本轮。']
index_md='\n'.join(lines)+'\n'

cards=[]
for s in chosen:
    esc=lambda x:html.escape(str(x),quote=True)
    src=s['localScreenshot'] or ''
    cards.append(f'''<article class="card" data-group="{esc(s['group'])}" data-search="{esc(s['label']+' '+s['title']+' '+s['id'])}">
<div class="thumb"><a href="{esc(src)}" target="_blank" rel="noopener"><img loading="lazy" src="{esc(src)}" alt="{esc(s['label'])}原型截图"></a></div>
<div class="details"><div class="group">{esc(s['group'])}</div><h2>{esc(s['label'])}</h2><p>{esc(s['title'])}</p><code>{esc(s['id'])}</code><div class="state">{'本地语义修正版 · 待人工确认' if s.get('localCorrection') else ('自动评审候选 · 待人工确认' if s['batch']!='original' else '既有基线 · 按修正记录核对')}</div>{('<p class="notice">核对修正：'+esc(s['correction'])+' <a href="AUTO-REVIEW-RESULTS.md">复审记录</a></p>') if s['correction'] else ''}<a href="{esc(src)}" target="_blank" rel="noopener">打开完整截图 ↗</a>{(' · <a href="'+esc(s['originalScreenshot'])+'" target="_blank" rel="noopener">Stitch原图 ↗</a>') if s.get('localCorrection') else ''}</div></article>''')
options=''.join('<option>'+html.escape(g)+'</option>' for g in dict.fromkeys(s['group'] for s in chosen))
gallery='''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DocFabric 原型人工核对</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f8fafc;color:#0f172a;font:14px/1.6 Inter,-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}header{background:white;border-bottom:1px solid #e2e8f0;padding:24px 4vw}h1{margin:0;font-size:25px}header p{margin:8px 0;color:#475569}a{color:#4338ca}nav{display:flex;gap:18px;flex-wrap:wrap}main{padding:24px 4vw}.controls{position:sticky;top:0;background:#f8fafcf5;padding:12px 0;display:flex;gap:12px;align-items:center;z-index:1}.controls input,.controls select{padding:10px;border:1px solid #cbd5e1;border-radius:6px;background:white;font:inherit}.controls input{width:min(480px,50vw)}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:20px}.card{background:white;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden}.thumb{height:270px;overflow:hidden;background:#eef2ff}.thumb img{width:100%;height:100%;object-fit:contain;object-position:top}.details{padding:16px}.details h2{margin:4px 0;font-size:18px}.details p{font-size:12px;color:#475569;overflow-wrap:anywhere}.details code{font-size:11px;color:#64748b;overflow-wrap:anywhere}.group{font-size:12px;color:#4338ca}.state{margin:12px 0;font-size:12px;color:#475569}.notice{padding:12px;background:#fff7ed;border:1px solid #fed7aa;border-radius:6px;margin:16px 0}.card[hidden]{display:none}a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #818cf8;outline-offset:3px}footer{padding:24px 4vw;color:#475569}@media(max-width:600px){.grid{grid-template-columns:1fr}.controls{flex-wrap:wrap}.controls input{width:100%}.thumb{height:240px}}</style>
<header><h1>DocFabric 原型人工核对</h1><p>2026-10-17 · SELECTED 个页面与状态模板 · 自动评审候选，等待人工确认 · 未进入功能开发</p><nav><a href="REVIEW-INDEX.md">页面索引</a><a href="REVIEW-FINDINGS-2026-10-17.md">问题与修正</a><a href="HUMAN-REVIEW-CHECKLIST.md">人工核对清单</a><a href="STATE-ACCEPTANCE-MATRIX.md">关键状态</a><a href="https://stitch.withgoogle.com/projects/933143542166263142" target="_blank" rel="noopener">Stitch 项目 ↗</a></nav></header>
<main><div class="notice">此画廊显示选定候选截图，点击可放大。五页标为本地语义修正版，保留Stitch原图对照；它们未写回Stitch，也不是已实现的产品。既有稿请结合修正记录核对；键盘、权限、保存与发布行为留待实现实测。</div><div class="controls"><input id="q" placeholder="搜索页面、模块或 Screen ID" aria-label="搜索页面"><select id="group" aria-label="按模块筛选"><option value="">全部模块</option>OPTIONS</select><span id="count" aria-live="polite"></span></div><section class="grid">CARDS</section></main><footer>来源：projects/933143542166263142。保留旧稿与修订链；不执行 Stitch 导出的 HTML 脚本。人工确认后再冻结并启动开发。</footer>
<script>const q=document.getElementById('q'),g=document.getElementById('group'),cards=[...document.querySelectorAll('.card')],n=document.getElementById('count');function filter(){let count=0;const term=q.value.toLowerCase();for(const c of cards){const ok=(!g.value||c.dataset.group===g.value)&&c.dataset.search.toLowerCase().includes(term);c.hidden=!ok;if(ok)count++}n.textContent=`显示 ${count} / ${cards.length}`;}q.addEventListener('input',filter);g.addEventListener('change',filter);filter();</script></html>'''
gallery=gallery.replace('SELECTED',str(len(chosen))).replace('OPTIONS',options).replace('CARDS','\n'.join(cards))
result={'registry':registry,'indexMarkdown':index_md,'galleryHtml':gallery,
 'stats':{'selected':len(chosen),'allVersions':len(all_screens),'unmapped':unknown,'missingEvidence':missing}}
if '--json' in sys.argv: print(json.dumps(result,ensure_ascii=False))
else: print(json.dumps(result['stats'],ensure_ascii=False,indent=2))
