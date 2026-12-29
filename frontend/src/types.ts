import type {AgentInfo} from './agents';
export type ControlMode = 'team' | 'robot' | 'squad' | 'distributed' | 'adaptive';
export const MODE_LABELS: Record<ControlMode,string> = {team:'全队统筹',robot:'单机专精',squad:'单机专精组队',distributed:'多机协同',adaptive:'自由适配'};
// Rules seasons: each has its own field, roster and construction rules (config/rules.json seasons).
export type Season='2026'|'2027';
export const DEFAULT_SEASON:Season='2027';
export const SEASON_SLOTS:Record<Season,readonly number[]>={'2026':[1,2,3,4,6,7],'2027':[1,3,4,6,7]};
export const SEASON_MAPS:Record<Season,string>={'2026':'rmuc2026','2027':'rmuc2027'};
export const SEASON_LABELS:Record<Season,string>={'2026':'RMUC 2026','2027':'RMUC 2027'};
export const seasonOfMap=(map?:string|null):Season=>map==='rmuc2026'?'2026':'2027';
export interface SeasonLegality{legal:boolean;role:string;issues:{code:string;zh:string;en:string}[]}
export type TeamId='red'|'blue';
export type TeamLineup=Record<string,number>;
export interface ArmHardware {base_m:number[];shoulder_rest_z_m:number;stowed:number[];limits:number[][];workspace_half_m?:number;tool_length_m:number;jaw_travel_m:number}
export interface DroneHardware{mass_kg:number;size_m:number;battery_wh:number;speed_reference_mps:number;impact_integrity:number;rotor_count:number}
export interface RobotHardware {wheelbase_m?:number;track_m?:number;com_m?:number[];suspension_sag_m?:number;launcher_install_s?:number;pitch_limits_rad?:number[];slot:number;role:Role;season?:Season;seasons?:Partial<Record<Season,SeasonLegality>>;base_model?:number;drone?:DroneHardware;drone_count?:number;launcher?:string;launcher_module_kg?:number;step_climb_m?:number;initial_stats_by_season?:Partial<Record<Season,{hp:number;power_w:number;max_heat:number;cooling:number;damage:number;ammo:number}>>;name:string;focus:string;asset:string;bare_mass_kg:number;mass_kg:number;battery_wh:number;stowed_m:number[];extended_m:number[];chassis_type:string;wheel_radius_m:number;wheel_width_m?:number;suspension_rest_m:number;suspension_travel_m?:number;arm_count:number;rotor_count:number;deploy_allowed:boolean;transform_allowed:boolean;muzzle_z_m:number;folded_muzzle_z_m?:number;folded_height_m?:number;capabilities:Record<string,unknown>;speed_reference_mps:number;flight_power_max_w?:number;steer_rate_rad_s?:number;leg_min_m?:number;leg_max_m?:number;leg_nominal_m?:number;leg_type?:string;hip_speed_rad_s?:number;hero_profile?:string;chassis_profile?:string;weapon_profile?:string;arm?:ArmHardware;arm2?:ArmHardware;initial_stats?:{hp:number;power_w:number;max_heat:number;cooling:number;damage:number;ammo:number}}
export type Role='hero'|'engineer'|'infantry'|'sentry'|'scout'|'aerial'|'heavy';
// 42 mm launchers: the 2026 hero and the 2027 heavy robot.
export const is42=(role?:Role)=>role==='hero'||role==='heavy';
export interface Drone{id:string;index:number;state:'docked'|'flying'|'down'|'disabled';x:number;y:number;z:number;vx:number;vy:number;vz:number;quaternion:number[];battery_wh:number;integrity:number;strikes:number;power_w:number;dock:number[]}
export interface Robot {id:string;slot:number;model_slot?:number;team:TeamId;role:Role;x:number;y:number;z:number;vx:number;vy:number;vz:number;hp:number;max_hp:number;ammo:number;aim:number;pitch:number;heading:number;radius:number;cooldown:number;skill_cooldown:number;shield:number;energy:number;heat:number;overheated:boolean;dash:number;armor:number;level:number;kills:number;damage:number;alive:boolean;upgrades:Record<string,number>;max_heat:number;cooling_rate:number;experience:number;power_limit:number;power_w:number;buffer_energy_j:number;deployed:boolean;weak:boolean;invulnerable:boolean;support_active:boolean;support_time:number;carried_units:number;unit_pickup?:{stage:string;elapsed:number;progress:number;held:boolean;arm?:number;point:number[];direction:number[]};respawn_progress:number;respawn_required:number;fortress_hold?:number;fortress_last_contact?:number;last_raw_zones?:string[];last_shot_time?:number;last_damage_time?:number;design_name?:string;design_focus?:string;model_asset?:string;mass_kg?:number;bare_mass_kg?:number;chassis_size_m?:number[];quaternion?:number[];angular_velocity?:number[];suspension?:number[];wheel_loads_n?:number[];wheel_angular_velocity?:number[];grounded?:boolean;motor_power_w?:number;battery_remaining_wh?:number;supercap_energy_j?:number;charging_power_w?:number;arm_extension?:number;arm_joints?:number[];arm_tip?:number[];arm_mode?:string;arm2_joints?:number[];arm2_tip?:number[];arm2_mode?:string;arm_count?:number;steering_angles?:number[];chassis_type?:string;deploy_allowed?:boolean;transform_allowed?:boolean;transform_progress?:number;rescue_target?:string|null;rescue_contact?:boolean;legs?:number[];hip_angle?:number;self_righting?:boolean;armor_side_center_z_m?:number;powered?:boolean;tipped?:boolean;upright?:number;crouched?:boolean;muzzle_height_m?:number;muzzle_reach_m?:number;speed_reference_mps?:number;armor_center_z_m?:number;armor_inset_m?:number;armor_mount_offset_m?:number;armor_side_mount_offset_m?:number;armor_hit_face_offset_m?:number;yellow_cards?:number;red_card?:boolean;fpv_blocked_until?:number;overspeed_locked?:boolean;overspeed_permanent_lock?:boolean;heat_permanent_lock?:boolean;launcher_fault?:boolean;launcher?:'locked'|'unlocked'|'installing'|'fitted'|'installed';launcher_progress?:number;launcher_interlock?:boolean;posture?:'attack'|'defense'|'move';posture_enhanced?:boolean;posture_time?:number[];rotors_stopped?:boolean;drones?:Drone[];
  pending_ammo?:[number,number][];
  // Serial suspension in -Y, +Y order. Hip and relative knee angles are measured
  // from the downward bind pose. Wheel angles are continuous chassis-relative radians.
  serial_leg_joints?:[[number,number],[number,number]];
  wheel_angles?:[number,number];
  serial_motor_speeds?:[[number,number,number],[number,number,number]];
  serial_motor_torques?:[[number,number,number],[number,number,number]];
  arm_joint_velocities?:number[];arm2_joint_velocities?:number[];
  arm_joint_efforts?:number[];arm2_joint_efforts?:number[];
  arm_motor_power_w?:number;arm2_motor_power_w?:number;
  // Final buff values the engine applied this tick (same-kind gains already took the maximum).
  attack_multiplier?:number;defense_buff?:number;vulnerability?:number;cooling_multiplier?:number;cooling_bonus?:number}
export interface MatchEvent {type:string;tick:number;requested_tick?:number;kind?:string;logs?:string[];budget_s?:number;slots?:number[]|null;disabled?:boolean;consecutive_timeouts?:number;instant?:boolean;cost?:number;time?:number;id?:string;target?:string;x?:number;y?:number;z?:number;robot?:string;killer?:string;team?:TeamId;role?:Role;zone?:string;message?:string;reason?:string;branch?:string;damage?:number;angle?:number;pitch?:number;radius?:number;winner?:TeamId|null;target_team?:TeamId;weakspot?:boolean;impulse_n_s?:number;muzzle_origin?:boolean;
  timing?:{
    tick:number;complete:boolean;total_ms:number;decision_ms?:number;limit_ms?:number;reply_ms?:number;
    deadline_stage?:string;draining_tick?:number;stages_ms:Record<string,number>;
    frame?:{budget_ms:number;wait_ms:number;poll_ms:number;error_ms?:number};
    worker?:{input_ms?:number;decode_ms:number;decode_cpu_ms?:number;act_ms:number;act_cpu_ms:number;
      encode_ms:number;encode_cpu_ms?:number;return_ms?:number};
  };
  // 2027 event attribution: `source` is the shooter of a `hit`, `robot` on a structure hit is the
  // attacker, and `drone` (with `valid`/`by`) identifies the aerial body that struck or was hit.
  source?:string;drone?:string;by?:string;valid?:boolean}
export interface Projectile {id:number;team:TeamId;source:string;role:Role;x:number;y:number;z:number;vx:number;vy:number;vz:number;radius:number;remaining:number;damage:number}
export interface RebuildProgress {robot:string;elapsed:number;required:number;progress:number}
export interface Structure {x:number;y:number;hp:number;max_hp:number;radius:number;owner?:TeamId|null;z?:number;armor_open?:boolean;armor_open_progress?:number;armor_plates?:{center:number[];normal:number[];width:number;height:number;heavy_only:boolean;weakspot:boolean}[];shield_hp?:number;rotation?:number;yaw?:number;rotation_stopped?:boolean;ever_destroyed?:boolean;rebuild?:RebuildProgress|null}
export interface Terrain{x:number;y:number;w:number;h:number;kind:string;elevation:number;direction:number;axis:string;speed_multiplier:number;polygon?:number[][];ramp_start?:number[];ramp_end?:number[];base_elevation?:number;edge_ramp_m?:number;bump_pitch?:number;bump_height?:number;id?:string}
export interface ControlPosition{owner:TeamId;kind:'outpost'|'base';zones:string[];controller:TeamId;control:'full'|'temporary';progress:number;active:TeamId[]}
export interface Arena{name:string;width:number;height:number;asset:string;layout_revision?:string;season?:Season;floor_slope_deg?:number;hangars?:Record<TeamId,{x:number;y:number;z:number;yaw:number}>;structure_assets?:{base:string;outpost:string;rune?:string;core?:string};rune?:{x:number;y:number;z:number;axis_yaw?:number;face_offset_m?:number;arm_radius_m?:number};assembly_frames?:Record<TeamId,{origin:number[];x_axis:number[];y_axis:number[];z0_m:number;initial_pose:number[]}>;obstacles:{x:number;y:number;w:number;h:number;height:number;kind:string;rotation?:number;bottom?:number}[];terrain:Terrain[];zones:{id:string;x:number;y:number;radius:number;polygon?:number[][]}[]}
export const CURRENT_SLOTS=[1,2,3,4,6,7] as const;
export const frameSeason=(f?:{season?:string;arena?:{name:string}}|null):Season=>f?.season==='2027'||f?.arena?.name==='rmuc2027'?'2027':'2026';
// The base's outpost protection: in 2026 while its outpost stands (5.5.1); in 2027 while the team
// fully controls its own outpost position (5.6.1), which an outpost rebuilt by the enemy does not give.
export const baseProtected=(f:{season?:string;arena?:{name:string};positions?:Record<string,ControlPosition>;outposts?:Record<TeamId,Structure>},team:TeamId)=>{
  if(frameSeason(f)==='2027'){const p=f.positions?.[`${team}_outpost`];return !!p&&p.controller===team&&p.control==='full';}
  return (f.outposts?.[team]?.hp??0)>0;
};
// 2027 outposts change hands when destroyed (5.6.1): the team that holds the one on `team`'s half.
export const outpostHolder=(f:{outposts?:Record<TeamId,Structure>},team:TeamId):TeamId=>f.outposts?.[team]?.owner??team;
export interface Frame {api_version:number;engine:string;rules:string;season?:Season;positions?:Record<string,ControlPosition>;tick:number;time:number;dt:number;remaining:number;duration:number;seed:number;outposts:Frame['bases'];runes:Record<TeamId,any>;assemblies:Record<TeamId,any>;rulebook_rules:any;roster?:number[]|Record<TeamId,number[]>;status:'ready'|'running'|'finished';winner:TeamId|null;reason:string|null;arena:Arena;robots:Robot[];robot_models?:Record<string,RobotHardware>;bases:Record<TeamId,Structure>;teams:Record<TeamId,{score:number;resources:number;kills:number;captured_seconds:number;control?:number|null;attack_damage?:number;launcher_unlock_s?:number|null;completed_difficulties?:number[];next_tech_income?:number;tech_income?:number}>;zones:Record<string,{owner:TeamId|null;progress:number;contested:boolean;occupants?:string[]}>;projectiles:Projectile[];events:MatchEvent[]}
export interface Metadata {commanders?:Partial<Record<TeamId,import('./commanderTimeline').CommanderRecord>>;battle_settings?:Record<string,number>;save_mp4?:boolean;match_mode?:'standard'|'deck';season?:Season;roster?:number[]|Record<TeamId,number[]>;lineups?:Record<TeamId,{slot:number;model:number}[]>;team_lineup?:TeamLineup;red_lineup?:TeamLineup;blue_lineup?:TeamLineup;seed:number;duration:number;map:string;dt?:number;match_id?:string;engine?:string;rules?:string;teams:Record<TeamId,{name:string;version:string;mode:ControlMode;agent?:AgentInfo|null;display_name?:string;plan?:Pick<Showcase,'title'|'tagline'|'phases'|'units'>;cards?:{name:string;version:string;model:number;agent?:AgentInfo|null}[]}>;
  // Per deployed robot: the agent that generated its strategy, keyed by deployment slot.
  agents?:Record<TeamId,Record<string,AgentInfo&{strategy?:string}>>;
  // Uploaded robot appearances, keyed by hardware model number.
  skins?:Record<TeamId,Record<string,RobotSkin>>}
export interface Prematch {stage:'self_check'|'countdown';remaining:number;duration:number}
export interface ServerState {frame:Frame;revision:number;paused:boolean;speed:number;error:string|null;metadata:Metadata|null;sandbox:string;match_id:string|null;events:MatchEvent[];diagnostics?:MatchEvent[];busy:boolean;prematch?:Prematch|null;strategy_version?:string|null}
export interface Replay {format:'rmuc-replay-v2'|'rmuc-replay-v3'|'rmuc-replay-v4';static?:Partial<Frame>;metadata:Metadata;frames:Frame[];actions:unknown[];diagnostics:MatchEvent[];result:{policy_lags?:number;runtime_warnings?:number;winner:TeamId|null;reason:string;time:number;digest:string;policy_errors:number}}
export interface CatalogEntry{name:string;version:string;mode:ControlMode;season?:Season;robot?:number;model_name?:string;role?:Role;preset?:{id:'balanced'|'assault'|'guard';name:string;description:string};team_lineup?:TeamLineup;agent?:AgentInfo;display_name?:string}
// Display sidecars of a submission (rmuc_arena/showcase.py): the upload questionnaire and the agent-written showcase.json.
export type Tactic='balanced'|'assault'|'siege'|'guard'|'economy';
export type StrategyTag='rune'|'assembly'|'rescue'|'aerial'|'sniping'|'mobility'|'comms'|'focus_fire'|'outpost_rush'|'base_rush';
export interface StrategyProfile{format:'rmuc-strategy-profile-v1';agent:AgentInfo;tactic:Tactic;tags:StrategyTag[];display_name?:string;author?:string;github?:string;description?:string;created_at?:number}
export type StyleKey='aggression'|'defense'|'economy'|'objective'|'teamwork'|'adaptability';
export interface Showcase{format:'rmuc-showcase-v1';title:string;tagline:string;summary:string;style:Record<StyleKey,number>;phases:{from:number;to:number;title:string;goal:string;focus:'attack'|'defense'|'economy'|'objective'|'support'}[];units:{name:string;role:string;task:string;route:number[][];anchor?:number[]}[];rules:{when:string;then:string}[];priorities:string[];strengths:string[];weaknesses:string[];generated_by?:AgentInfo}
export interface StrategySummary extends CatalogEntry{key:string;bundled:boolean;profile:StrategyProfile;showcase:Pick<Showcase,'title'|'tagline'|'style'>|null;standing?:{rating:number;games:number;wins:number;losses:number;draws:number};created_at?:number}
export interface StrategyDetail extends Omit<StrategySummary,'showcase'>{showcase:Showcase|null;files:{name:string;bytes:number;lines:number;sha256:string}[]}
// An uploaded robot appearance: a GLB shown in place of its hardware model, which keeps the physics.
export interface RobotSkin{id:string;name:string;base_model:number;forward:'+x'|'-x'|'+z'|'-z';asset:string;author?:string;bytes?:number;created_at?:number}
export interface MatchRecord{has_video?:boolean;video_bytes?:number;video_status?:string|null;video_error?:string|null;id:string;created_at:string;status:string;metadata:Metadata;result:Replay['result']|null;has_replay:boolean;replay_bytes?:number;error:string|null}
export interface Standing{identity:string;name:string;version:string;mode:ControlMode;rating:number;games:number;wins:number;losses:number;draws:number}
export type CameraMode='orbit'|'top'|'follow'|'fpv'|'cinematic';
// A pilot's live view angles; the scene reads them every frame instead of the frame data,
// so the camera answers the mouse without waiting for the next snapshot.
export interface PilotView{yaw:number;pitch:number}
export interface RenderFeed{
  frame:Frame|null;previous:Frame|null;received:number;speed:number;paused:boolean;events:MatchEvent[];generation:string;replay:boolean;
  // Fraction of the snapshot pair shown on this render. Replays supply their own phase.
  alpha?:number;
  // Live packet interval in wall-clock ms and the fraction already covered by a late packet.
  pace?:number;phaseStart?:number;
}
export const ROLE_NAMES:Record<Role,string>={hero:'英雄',engineer:'工程',infantry:'步兵',sentry:'哨兵',scout:'侦察',aerial:'空中',heavy:'重型'};
export const TEAM_COLORS={red:'#ff4d40',blue:'#3b93ff'};

export interface MatchLog {format?:string;match_id:string;status:string;metadata:Metadata;result:Replay["result"]|null;error:string|null;summary:{policy_errors:number;policy_lags:number;runtime_warnings:number};entries:MatchEvent[]}
