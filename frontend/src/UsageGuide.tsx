import {useLanguage} from './i18n/locale';
import {useMemo,useEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft,ArrowRight} from 'lucide-react';
import {CAMERA_MODES} from './CameraControls';
import './usageGuide.css';

type Topic={
  id:string;
  label:string;
  title:string;
  rows:[ReactNode,ReactNode][];
  note:ReactNode;
};

function guideTopics(online:boolean){
const start:Topic={
  id:'start',label:'本机开赛',title:'开始第一场比赛',
  rows:[
    ['界面语言','点右上角的 EN 切换到英文，点中文切回。应用会记住你的选择。'],
    ['选对战模式',<>第一次先选 <strong>RM 对战</strong>，保留默认的 RMUC 2027 和两队策略。想逐台配卡或让两边上场数量不同，选<strong>自由对战</strong>。</>],
    ['配红蓝阵容',<>在画面下方点策略名可更换一方，点「浏览策略」可以比较两队。自由对战中点「编辑阵容」，选好型号、打法、阵营和数量，再点「完成配置」。</>],
    ['调整本局',<>打开右侧「本局」，可以调整阵容、更换机器人外观、上传策略、修改随机种子。弹丸散布、相机视野等参数在右上角「战场设置」。</>],
    ['开始对战',<>点击「开始对战」，选择「录制本局」或「不录像」。每局单独选择，不录像也能回看对局数据。</>],
    ['选驾驶席',<>想自己驾驶，先点击一侧战场，再选机器人。想看策略自动对打，点「仅观战」。阵容展示时可点「跳过」进入倒计时。</>],
  ],
  note:<>内置代码策略开赛无需 API 密钥。选「仅观战」后，先看前哨站，再观察基地的「无敌」标记什么时候消失。</>,
};

const commander:Topic={
  id:'commander',label:'LLM 指挥官',title:'让模型在战斗中做决定',
  rows:[
    ['选择一方',<>本机「RM 对战」选择 <strong>RMUC 2027</strong>，在红方或蓝方点「LLM 指挥官」。请使用「可信本地策略」，并确认双方代码都可信。模型对战不计 Elo。</>],
    ['单层或双层',<>单层由一个模型给 3、4、7 号分配任务，Astra 脚本控制全队。双层把制定全局目标和调整前线分工交给两个模型，可分别设定间隔和调用上限。</>],
    ['直接控制',<>「端到端实时」由一个模型操作整队。「多智能体」由五个独立会话各控一台，靠队内信号配合。「混合控制」只把选中的机位交给实时模型，指令过期后由脚本接手。</>],
    ['连接服务',<>填写模型 ID、服务根地址和密钥。使用 OpenAI 预设时，留空密钥可读取启动应用时的 <code>OPENAI_API_KEY</code>。选择「战术画面」需使用支持图像输入的模型。</>],
    ['控制费用',<>先降低单局调用上限，点「保存并启用」。两队分别累计调用次数，多智能体由五个机位共享本队上限。额度耗尽后，端到端实时和多智能体失去有效指令的地面机器人会刹车。</>],
    ['赛前练习',<>三种直接控制模式可先和内置 Astra 练习，最长 300 秒，填 0 跳过。练习调用上限单独设置，复盘另计。点「指挥 → 赛前经验」查看正式比赛使用的经验。</>],
    ['跨局记忆',<>勾选「保留跨局记忆」可读取本机经验，赛后复盘并积累经验。关闭后不再读写已有记忆。要删除当前配置的记忆，回到指挥设置点「清除记忆」。历史回放仍保留赛前经验。</>],
    ['查看指挥',<>看顶部机器人卡片的任务，点击战术摘要或右侧「指挥」查看最近决策。回放时点一条记录可跳到生效时刻。要恢复原版 Astra，备战时点「指挥配置 → 切回脚本」。</>],
  ],
  note:<>战况摘要、战术图或复盘经验会发送给所选模型服务，云端调用可能收费。数据回放保留决策和动作，重看时不再调用模型。</>,
};

const onlinePlay:Topic={
  id:'online',label:'在线对战',title:'和朋友用房间码对战',
  rows:[
    ['进入同一大厅',<>桌面端在主页选「在线对战」，再点「打开云端大厅」。房主输入昵称并创建房间，把 <strong>6 位房间码</strong>或邀请链接发给朋友。朋友在同一大厅输入昵称和房间码，点「加入房间」。</>],
    ['分配席位',<>房主分别为红蓝双方选择整队策略（Gemini 4 Neon、Claude Opus 5.6 · 闪击或 Astra Persistent）或单机策略卡，把可接管的地面席位设为「真人」。玩家点「加入」入座，不选席位即可观战。</>],
    ['准备开赛',<>每位驾驶员点「准备」并选择是否录像。全员准备后，房主点「开始比赛」。调整阵容后需要重新准备。</>],
    ['断线重连',<>断线期间策略自动接管。等待自动重连，或在原标签页选择「重连上次房间」。想主动交给策略，按 <kbd>P</kbd> 选「交还策略托管」，之后点「回到驾驶席」接手。</>],
  ],
  note:<>整队策略使用固定阵容，统一指挥空位和断线席位。想逐台选择型号、打法，可切换到单机策略卡。</>,
};

const shared:Topic[]=[
  {
    id:'watch',label:'观战与全屏',title:'全屏观看和切换镜头',
    rows:[
      [<kbd>F</kbd>,<>观战时切换全屏，按 <kbd>Esc</kbd> 退出。本机也可以点右下角「全屏」，赛前展示期间同样可用。</>],
      ['本机镜头',<div className="ug-cameras">{CAMERA_MODES.map(m=><span key={m.id}><kbd>{m.key}</kbd> {m.label}</span>)}<p>也可以在右侧「镜头」里切换，同一处还能选跟随目标和画质。</p></div>],
      ['跟随目标',<>观战时点击机器人即可跟随，拖动鼠标绕机体观察，滚轮调整远近。本机按 <kbd>4</kbd> 切换到它的第一视角。</>],
      ['返回全景',<>点击画面左下角「返回默认视角」或按 <kbd>1</kbd>。自由镜头拖动或缩放后也能这样复位。</>],
      [<kbd>空格</kbd>,<>暂停或继续本机对局和回放。用底部进度条旁的倍速菜单调整速度。联机比赛由房间同步计时。</>],
      ['本机数据',<>右侧「数据」显示双方建筑、金币和每台机器人的实时状态，最下面可以打开比赛日志。</>],
    ],
    note:<>驾驶时用 <kbd>P</kbd> 打开驾驶菜单，再点「全屏」。此时 <kbd>F</kbd> 留给支持登阶的机型。</>,
  },
  {
    id:'pilot',label:'驾驶操作',title:'驾驶机器人',
    rows:[
      ['移动与刹车',<><kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> 移动，松开自动刹车。按 <kbd>X</kbd> 主动刹车。</>],
      ['瞄准与射击',<>点击画面锁定鼠标。移动鼠标或用方向键转动云台，左键开火。按住右键自动瞄准离准星最近的装甲板。</>],
      [<kbd>空格</kbd>,<>轮足机型跳跃，其他机型开火。轮足机型用鼠标左键开火。</>],
      [<kbd>F</kbd>,<>支持登阶的机型靠近台阶时，按住 F 并向前抵住台阶，机器人会自动抬腿。</>],
      [<kbd>P</kbd>,<>打开驾驶菜单，查看当前机型的专属操作。点「继续操控」返回驾驶。单机中点「退出驾驶」可把机器人交还策略。</>],
    ],
    note:<>本机只切到第一视角仍在观战。要接管机器人，比赛开始后按 <kbd>P</kbd>，或点底部的「驾驶机器人」，打开驾驶菜单选机。</>,
  },
  {
    id:'revive',label:'复活与补给',title:'被击毁后如何返场',
    rows:[
      ['金币买活',<>在复活面板点击金币按钮，花费队伍金币立即满血返场。前 3 秒无敌但处于虚弱状态，无法开火。观战时可通过机体上方的金色「买活」标记和提示音识别。</>],
      ['免费复活',<>点击「免费复活」或按 <kbd>Y</kbd>，等进度条走完后恢复 10% 血量。返场后回己方补给区或基地解除虚弱。</>],
      ['购买弹药',<>在己方补给区按 <kbd>O</kbd> 打开弹药购买面板。</>],
      ['远程补给',<>按 <kbd>H</kbd> 选择弹药或回血。连续 6 秒没有开火、没有受到伤害后，才可购买。</>],
    ],
    note:<>两种复活都保留等级和经验。红牌罚下的机器人本局不能复活。</>,
  },
  {
    id:'record',label:'录像与回放',title:'保存比赛，回看关键时刻',
    rows:[
      ['本机回放',<>赛后点「回到战场」准备下一局。想重看上一局，打开「比赛与回放」，在对应场次点「播放」，拖动底部进度条定位时间，看完点「退出回放」。</>],
      ['本机 MP4',<>开赛前选「录制本局」，从赛前展示录到赛后结算。转码完成后，在「比赛与回放」点该场的「MP4」观看和下载。</>],
      ['本机片段',<>只要一小段，打开右侧「录制」，点「录制片段」，停止后自动下载 MP4。导出和载入回放文件也在这里。</>],
      ['清理空间',<>在「比赛与回放」点「批量管理」，勾选比赛后删除。记录、回放和视频会一起清掉，无法恢复。</>],
      ['联机 WebM',<>在大厅点「本局录像」选择是否录制自己的画面。驾驶员准备时或房主开赛时，尚未选择会收到提示。观战者想录像也要在开赛前选好。</>],
      ['找不到下载',<>联机录像结束会自动请求下载。如果浏览器拦截下载，离开页面前展开「本机录像」重新下载。</>],
    ],
    note:<>联机录像只保存在录制者自己的设备上。请等文件保存完成再刷新页面或关闭窗口。</>,
  },
];
const desktopTopics=[start,commander,...shared,onlinePlay];
const onlineTopics=[onlinePlay,...shared,start];
return online?onlineTopics:desktopTopics;
}

export function UsageGuide({onHome,backLabel='返回主页',online=false}:{
  onHome:()=>void;backLabel?:string;online?:boolean;
}){
  const [index,setIndex]=useState(0);
  const guide=useRef<HTMLElement>(null);
  const lang=useLanguage();
  const topics=useMemo(()=>guideTopics(online),[online,lang]);
  const current=topics[index],next=topics[(index+1)%topics.length];
  useEffect(()=>{
    if(online)guide.current?.scrollTo(0,0);
    else window.scrollTo(0,0);
  },[index,online]);
  return <main ref={guide} className={'usage-guide'+(online?' ug-online':'')} aria-labelledby="ug-title">
    <div className="page">
      <div className="page-head">
        <h1 id="ug-title">使用说明</h1>
        <div className="page-actions"><button type="button" onClick={onHome}><ArrowLeft size={16}/>{backLabel}</button></div>
      </div>
      <div className="ug-layout">
        <nav aria-label="使用说明目录">
          {topics.map(({label,id},i)=><button key={id} type="button" className={'bars'+(i===index?' active':'')}
            aria-current={i===index?'true':undefined} aria-controls="ug-content" onClick={()=>setIndex(i)}>{label}</button>)}
        </nav>
        <article id="ug-content" aria-labelledby="ug-topic">
          <h2 id="ug-topic" aria-live="polite">{current.title}</h2>
          <div className="ug-body" key={current.id}>
            <dl className="rows">{current.rows.map(([key,value],i)=><div key={i}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
            <p className="note">{current.note}</p>
          </div>
          <button type="button" className="ug-next ghost" onClick={()=>setIndex((index+1)%topics.length)}>
            下一节：{next.label}<ArrowRight size={16}/>
          </button>
        </article>
      </div>
    </div>
  </main>;
}
