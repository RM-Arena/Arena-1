"""Public game settings shared by the desktop and isolated multiplayer servers."""
from . import __version__, seasons as season_rules
from .engine import _config as rules_config


def health_info(sandbox="built-in"):
    default=season_rules.DEFAULT_SEASON
    # Ammunition prices per season, so the cockpit can price an order before sending it.
    economy={}
    # Heat each round adds, so the cockpit can stop firing before the barrel crosses its limit.
    heat={}
    for season in season_rules.seasons():
        profile="rulebook_2027" if season=="2027" else "rulebook"
        ammo=rules_config.get(profile,{}).get("economy",{}).get("ammo",{})
        economy[season]={kind:{"local":{"batch":rule.get("local_batch",0),"cost":rule.get("local_cost",0),"cap":rule.get("team_purchase_cap",0)},
                                "remote":{"batch":rule.get("remote_batch",0),"cost":rule.get("remote_cost",0),"cap":rule.get("team_purchase_cap",0)}}
                         for kind,rule in ammo.items()}
        projectiles=rules_config.get(profile,{}).get("projectiles",{})
        heat[season]={kind:rule.get("heat_per_shot",0) for kind,rule in projectiles.items() if isinstance(rule,dict)}
    return {"version":__version__,"rules":season_rules.rules_profile(default),"season":default,"roster":list(season_rules.slots(default)),
            "team_size":len(season_rules.slots(default)),"seasons":season_rules.summary(),"duration":420,"engine":"rust",
            "simulation_hz":20,"policy_hz":10,"transport":"websocket","sandbox":sandbox,
            # Level spans, so a first-person HUD can draw the experience bar from the rules.
            "experience":{"thresholds":rules_config["rulebook"]["experience"]["thresholds"]},
            "economy":economy,"heat":heat}
