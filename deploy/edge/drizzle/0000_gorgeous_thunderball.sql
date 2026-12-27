CREATE TABLE `arena_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`game` text NOT NULL,
	`seat` text NOT NULL,
	`tick` integer NOT NULL,
	`seq` integer NOT NULL,
	`payload` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `game_steps` ON `arena_actions` (`game`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `game_seat_tick` ON `arena_actions` (`game`,`seat`,`tick`);--> statement-breakpoint
CREATE INDEX `action_expiry` ON `arena_actions` (`expires`);--> statement-breakpoint
CREATE TABLE `arena_rooms` (
	`code` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`expires` integer NOT NULL,
	`state` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `room_expiry` ON `arena_rooms` (`expires`);