-- Baseline Roles and Platform Settings
INSERT OR IGNORE INTO roles (name, description) VALUES
  ('learner', 'Student or participant: join meetings, take exams, view calendar, save library items.'),
  ('instructor', 'Educator or host: create meetings, manage exams & grading, publish materials, manage rooms.'),
  ('admin', 'Platform administrator: manage users, roles, audit logs, security policies, and infrastructure settings.');

INSERT OR IGNORE INTO platform_settings (key, value_json) VALUES
  ('security_policy', '{"allowPublicSignup":true,"requireRecordingConsent":true,"maxMeshParticipants":6,"examDefaultDeterrentNotice":true}'),
  ('branding', '{"platformName":"Celestial Meet","tagline":"Connect. Learn. Achieve.","supportEmail":"support@celestialmeet.edu"}');
