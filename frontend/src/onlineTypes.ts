import type {TeamId} from './types';

export type Tactic='balanced'|'assault'|'guard';
/** Whole teams the server ships. Every one plays its own registered lineup. */
export const TEAM_STRATEGIES={
  gemini4_neon:{name:'Gemini 4 Neon',short:'Neon',
    duties:{1:'备料 · 装炮接力',3:'东路猎哨 · 锁控制权',4:'西路猎哨 · 侧翼拆家',6:'四机破前哨 · 撞基地',7:'高地主炮 · 强化拆家'}},
  claude_opus56_blitz:{name:'Claude Opus 5.6 · 闪击',short:'闪击',
    duties:{1:'备料 · 装炮接力',3:'守控制权 · 收尾火力',4:'绕侧打基地',6:'无人机破前哨 · 撞基地',7:'主攻基地正面'}},
  gpt63_astra_persistent:{name:'Astra Persistent',short:'Astra',
    duties:{1:'装配 · 机动炮击',3:'抢敌方中区 · 交叉掩护',4:'守己方中区 · 补射基地',6:'三机破前哨 · 撞基地',7:'开小能量 · 高地远射'}},
} satisfies Record<string,{name:string;short:string;duties:Record<number,string>}>;
type TeamKey=keyof typeof TEAM_STRATEGIES;
export type TeamStrategy='cards'|TeamKey;
export type WholeTeam={name:string;short:string;duties:Record<number,string>};
/** The whole team commanding a side, or undefined while single-robot cards do. */
export const wholeTeam=(strategy?:TeamStrategy):WholeTeam|undefined=>
  strategy&&strategy!=='cards'?TEAM_STRATEGIES[strategy]:undefined;
export type OnlineModel={id:number;name:string;role:string;asset:string;tactics:Record<Tactic,string>};
export type OnlinePlayer={id:string;name:string;ready:boolean;connected:boolean};
export type OnlineSeat={team:TeamId;slot:number;model:number;tactic:Tactic;open:boolean;owner:string|null;manual:boolean};
export type OnlineRoom={
  code:string;phase:'lobby'|'loading'|'countdown'|'playing'|'finished';
  teamStrategies?:Record<TeamId,TeamStrategy>;
  engineLoading?:boolean;
  assetProgress?:{done:number;total:number};
  countdown:number;host:string;players:OnlinePlayer[];seats:OnlineSeat[];round:number;
};
export type RoomCommand=
  | {type:'team_strategy';team:TeamId;strategy:TeamStrategy}
  | {type:'configure';team:TeamId;slot:number;model?:number;tactic?:Tactic;open?:boolean}
  | {type:'claim';team:TeamId;slot:number}
  | {type:'release'|'ready'|'start'|'reset'};
export type OnlineLobbyProps={
  room:OnlineRoom|null;me:string;models:OnlineModel[];status:'idle'|'connecting'|'connected'|'reconnecting';
  error:string;endpoint:string;initialName:string;resumable:boolean;standalone:boolean;
  onConnect:(endpoint:string,name:string,code?:string)=>void;
  onResume:()=>void;onCancel:()=>void;onCommand:(cmd:RoomCommand)=>void;onLeave:()=>void;onBack:()=>void;
};
