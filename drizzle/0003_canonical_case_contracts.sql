CREATE TABLE `auth_sessions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`tokenId` varchar(64) NOT NULL,
	`userId` int NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`revokedAt` timestamp,
	`lastSeenAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `auth_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `auth_sessions_tokenId_unique` UNIQUE(`tokenId`)
);
--> statement-breakpoint
ALTER TABLE `mission_activity` ADD `previousHash` varchar(64);--> statement-breakpoint
ALTER TABLE `mission_activity` ADD `entryHash` varchar(64);--> statement-breakpoint
ALTER TABLE `mission_attachments` ADD `sha256` varchar(64);--> statement-breakpoint
ALTER TABLE `mission_attachments` ADD `storageProvider` varchar(32) DEFAULT 'forge' NOT NULL;--> statement-breakpoint
ALTER TABLE `report_records` ADD `missionInternalId` int;--> statement-breakpoint
ALTER TABLE `report_records` ADD `createdById` int;--> statement-breakpoint
ALTER TABLE `report_records` ADD `revision` int;--> statement-breakpoint
ALTER TABLE `report_records` ADD `source` varchar(16) DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `report_records` ADD `snapshot` json;--> statement-breakpoint
ALTER TABLE `report_records` ADD `contentHash` varchar(64);--> statement-breakpoint
ALTER TABLE `report_records` ADD CONSTRAINT `report_records_canonical_revision_unique` UNIQUE(`missionInternalId`,`revision`);--> statement-breakpoint
CREATE INDEX `auth_sessions_user_idx` ON `auth_sessions` (`userId`);--> statement-breakpoint
CREATE INDEX `auth_sessions_expiry_idx` ON `auth_sessions` (`expiresAt`);--> statement-breakpoint
CREATE INDEX `mission_attachments_sha256_idx` ON `mission_attachments` (`sha256`);--> statement-breakpoint
CREATE INDEX `mission_notifications_recipient_idx` ON `mission_notifications` (`recipientId`);--> statement-breakpoint
CREATE INDEX `report_records_mission_revision_idx` ON `report_records` (`missionInternalId`,`revision`);