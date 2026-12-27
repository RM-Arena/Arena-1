//! A single-threaded WebAssembly interface to the same deterministic match as
//! rmuc-sim. Input and output are owned by the instance. No WASI host access.
use rmuc_sim::Engine;
use serde_json::{json, Value};
use std::cell::RefCell;

#[derive(Default)]
struct Game {
    engine: Option<Engine>,
    request: Vec<u8>,
    reply: Vec<u8>,
}
thread_local! { static GAME: RefCell<Game> = RefCell::new(Game::default()); }

impl Game {
    fn apply(&mut self, op: u32) -> Result<Value, String> {
        if op == 0 {
            let req: Value = serde_json::from_slice(&self.request).map_err(|e| e.to_string())?;
            let lineup =
                serde_json::from_value(req["lineups"].clone()).map_err(|e| e.to_string())?;
            let engine = Engine::new_with_lineups(
                req["seed"].as_i64().ok_or("seed")?,
                420.,
                "rmuc2027",
                Some(lineup),
            )?;
            let snapshot = engine.snapshot();
            self.engine = Some(engine);
            return Ok(snapshot);
        }
        let engine = self.engine.as_mut().ok_or("missing match")?;
        match op {
            1 | 2 => {
                let commands: Value =
                    serde_json::from_slice(&self.request).map_err(|e| e.to_string())?;
                engine.advance(&commands);
                Ok(if op == 1 {
                    engine.dynamic_snapshot()
                } else {
                    Value::Null
                })
            }
            3 => Ok(engine.dynamic_snapshot()),
            4 => Ok(engine.observation_without_arena("red", None)),
            5 => Ok(engine.observation_without_arena("blue", None)),
            _ => Err("unknown operation".into()),
        }
    }
}

#[no_mangle]
pub extern "C" fn input(len: usize) -> *mut u8 {
    GAME.with(|cell| {
        let mut game = cell.borrow_mut();
        game.request.resize(len, 0);
        game.request.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn execute(op: u32) -> usize {
    GAME.with(|cell| {
        let mut game = cell.borrow_mut();
        let result = game
            .apply(op)
            .unwrap_or_else(|error| json!({"error":error}));
        game.reply.clear();
        serde_json::to_writer(&mut game.reply, &result).expect("encoded game state");
        game.reply.len()
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    GAME.with(|cell| cell.borrow().reply.as_ptr())
}
