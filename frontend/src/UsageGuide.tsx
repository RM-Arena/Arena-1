import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft,ArrowRight,ChevronRight,Coins,Gamepad2,Maximize2,Network,Play,Video,type LucideIcon} from 'lucide-react';
import {CAMERA_MODES} from './CameraControls';
import './usageGuide.css';

type Topic={
  id:string;
  label:string;
  icon:LucideIcon;
  title:string;
  rows:[ReactNode,ReactNode][];
  note:ReactNode;
};

const start:Topic={
  id:'start',label:'本机开赛',icon:Play,title:'开始第一场比赛',
  rows:[
    ['选对战模式',<>想用标准阵容对打，选<strong>RM 对战</strong>，默认是 RMUC 2027 的 5v5。想比较不同数量、型号的机器人，选<strong>自由对战</strong>。</>],
    ['配红蓝阵容',<>RM 对战分别选择红方策略和蓝方策略。自由对战点「配置机器人与策略」，选型号、策略、阵营和数量，分别加入两队，再点「完成配置」。</>],
    ['开始对战',<>点击「开始对战」，选择「录制本局」或「不录像」。每局单独选择，不录像也能回看对局数据。</>],
    ['选驾驶席',<>想自己驾驶，先点击一侧战场，再选机器人。想看策略自动对打，点「仅观战」。阵容展示时可点「跳过」进入倒计时。</>],
  ],
  note:<>第一次体验可以保留默认阵容，直接开始对战。选「仅观战」后按 <kbd>F</kbd> 全屏看赛前展示。</>,
};

const onlinePlay:Topic={
  id:'online',label:'在线对战',icon:Network,title:'和朋友用房间码对战',
  rows:[
    ['进入同一大厅',<>桌面端从「在线对战」点「打开云端大厅」。房主输入昵称并创建房间，把 <strong>6 位房间码</strong>或邀请链接发给朋友。朋友在同一大厅输入昵称和房间码，点「加入房间」。</>],
    ['分配席位',<>房主分别为红蓝双方选择整队策略（Claude Opus 5.6 · 闪击或 Astra Persistent）或单机策略卡，把可接管的地面席位设为「真人」。玩家点「加入」入座，不选席位即可观战。</>],
    ['准备开赛',<>每位驾驶员点「准备」并选择是否录像。全员准备后，房主点「开始比赛」。调整阵容后需要重新准备。</>],
    ['断线重连',<>断线期间策略自动接管。等待自动重连，或在原标签页选择「重连上次房间」。想主动交给策略，按 <kbd>P</kbd> 选「交还策略托管」，之后点「回到驾驶席」接手。</>],
  ],
  note:<>整队策略使用固定阵容，统一指挥空位和断线席位。想逐台选择型号、打法，可切换到单机策略卡。</>,
};

const shared:Topic[]=[
  {
    id:'watch',label:'观战与全屏',icon:Maximize2,title:'全屏观看和切换镜头',
    rows:[
      [<kbd>F</kbd>,<>观战时切换全屏，按 <kbd>Esc</kbd> 退出。本机赛前展示期间也可以全屏。</>],
      ['本机镜头',<div className="ug-cameras">{CAMERA_MODES.map(m=><span key={m.id}><kbd>{m.key}</kbd> {m.label}</span>)}</div>],
      ['跟随目标',<>观战时点击机器人即可跟随，拖动鼠标绕机体观察，滚轮调整远近。本机按 <kbd>4</kbd> 切换到它的第一视角。</>],
      ['返回全景',<>点击画面左下角「返回默认视角」或按 <kbd>1</kbd>。自由镜头拖动或缩放后也能这样复位。</>],
      [<kbd>空格</kbd>,<>暂停或继续本机对局和回放。可用进度条旁的倍速菜单调整速度。联机比赛由房间同步计时。</>],
    ],
    note:<>驾驶时用 <kbd>P</kbd> 打开驾驶菜单，再点「全屏」。此时 <kbd>F</kbd> 留给支持登阶的机型。</>,
  },
  {
    id:'pilot',label:'驾驶操作',icon:Gamepad2,title:'驾驶机器人',
    rows:[
      ['移动与刹车',<><kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> 移动，松开自动刹车。按 <kbd>X</kbd> 主动刹车。</>],
      ['瞄准与射击',<>点击画面锁定鼠标。移动鼠标或用方向键转动云台，左键开火。按住右键自动瞄准离准星最近的装甲板。</>],
      [<kbd>空格</kbd>,<>轮足机型跳跃，其他机型开火。轮足机型用鼠标左键开火。</>],
      [<kbd>F</kbd>,<>支持登阶的机型靠近台阶时，按住 F 并向前抵住台阶，机器人会自动抬腿。</>],
      [<kbd>P</kbd>,<>打开驾驶菜单，查看当前机型的专属操作。点「继续操控」返回驾驶。单机中点「退出驾驶」可把机器人交还策略。</>],
    ],
    note:<>本机只切到第一视角仍在观战。要接管机器人，比赛开始后按 <kbd>P</kbd> 打开驾驶菜单选机。</>,
  },
  {
    id:'revive',label:'复活与补给',icon:Coins,title:'被击毁后如何返场',
    rows:[
      ['金币买活',<>在复活面板点击金币按钮，花费队伍金币立即满血返场。前 3 秒无敌但处于虚弱状态，无法开火。观战时可通过机体上方的金色「买活」标记和提示音识别。</>],
      ['免费复活',<>点击「免费复活」或按 <kbd>Y</kbd>，等进度条走完后恢复 10% 血量。返场后回己方补给区或基地解除虚弱。</>],
      ['购买弹药',<>在己方补给区按 <kbd>O</kbd> 打开弹药购买面板。</>],
      ['远程补给',<>按 <kbd>H</kbd> 选择弹药或回血。连续 6 秒没有开火、没有受到伤害后，才可购买。</>],
    ],
    note:<>两种复活都保留等级和经验。红牌罚下的机器人本局不能复活。</>,
  },
  {
    id:'record',label:'录像与回放',icon:Video,title:'保存比赛，回看关键时刻',
    rows:[
      ['本机回放',<>赛后点「回到战场」准备下一局。想重看上一局，打开「比赛与回放」，在对应场次点「播放」，拖动进度条定位时间。</>],
      ['本机 MP4',<>开赛前选「录制本局」，从赛前展示录到赛后结算。转码完成后，在「比赛与回放」点该场的「MP4」保存视频。</>],
      ['联机 WebM',<>在大厅点「本局录像」选择是否录制自己的画面。驾驶员准备时或房主开赛时，尚未选择会收到提示。观战者想录像也要在开赛前选好。</>],
      ['找不到下载',<>联机录像结束会自动请求下载。如果浏览器拦截下载，离开页面前展开「本机录像」重新下载。</>],
    ],
    note:<>联机录像只保存在录制者自己的设备上。请等文件保存完成再刷新页面或关闭窗口。</>,
  },
];
const desktopTopics=[start,...shared,onlinePlay];
const onlineTopics=[onlinePlay,...shared,start];

export function UsageGuide({onHome,backLabel='返回主页',online=false}:{
  onHome:()=>void;backLabel?:string;online?:boolean;
}){
  const [index,setIndex]=useState(0);
  const guide=useRef<HTMLElement>(null);
  const topics=online?onlineTopics:desktopTopics;
  const current=topics[index],next=topics[(index+1)%topics.length];
  useEffect(()=>{
    if(online)guide.current?.scrollTo(0,0);
    else window.scrollTo(0,0);
  },[index,online]);
  return <main ref={guide} className={'usage-guide'+(online?' ug-online':'')} aria-labelledby="ug-title">
    <div className="ug-wrap">
      <div className="ug-heading">
        <div><span>ARENA-1 / FIELD GUIDE</span><h1 id="ug-title">使用说明</h1></div>
        <button type="button" onClick={onHome}><ArrowLeft size={15}/>{backLabel}</button>
      </div>
      <div className="ug-layout">
        <nav aria-label="使用说明目录">
          {topics.map(({icon:Icon,label,id},i)=><button key={id} type="button"
            aria-current={i===index?'true':undefined} aria-controls="ug-content" onClick={()=>setIndex(i)}>
            <Icon size={17}/>{label}<ChevronRight size={15}/>
          </button>)}
        </nav>
        <article id="ug-content" aria-labelledby="ug-topic">
          <h2 id="ug-topic" aria-live="polite"><span>{String(index+1).padStart(2,'0')}</span>{current.title}</h2>
          <dl>
            {current.rows.map(([key,value],i)=><div key={i}><dt>{key}</dt><dd>{value}</dd></div>)}
          </dl>
          <p className="ug-note">{current.note}</p>
          <button type="button" className="ug-next" onClick={()=>setIndex((index+1)%topics.length)}>
            <span>下一节</span>{next.label}<ArrowRight size={15}/>
          </button>
        </article>
      </div>
    </div>
  </main>;
}
