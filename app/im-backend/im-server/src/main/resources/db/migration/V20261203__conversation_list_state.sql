ALTER TABLE im_conversation_member
    ADD COLUMN list_state VARCHAR(8) NOT NULL DEFAULT 'NORMAL' AFTER is_muted;
