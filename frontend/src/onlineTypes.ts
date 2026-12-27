import type {TeamId} from './types';

export type Tactic='balanced'|'assault'|'guard';
export const ASTRA_STRATEGY='gpt63_astra_persistent';
export type TeamStrategy='cards'|typeof ASTRA_STRATEGY;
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
