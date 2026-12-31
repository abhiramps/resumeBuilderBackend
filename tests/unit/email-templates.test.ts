import path from 'path';
import {
  EMAIL_SUBJECTS,
  buildSupabaseEmailTemplatesPayload,
} from '../../scripts/sync-supabase-email-templates';

const TEMPLATES_DIR = path.resolve(__dirname, '../../email-templates');

describe('Supabase Auth Email Templates & Sync Payload', () => {
  it('loads all three branded HTML templates into a Supabase Management API payload', () => {
    const payload = buildSupabaseEmailTemplatesPayload(TEMPLATES_DIR);

    expect(payload.mailer_subjects_confirmation).toBe('Confirm your ResumeBuildr email');
    expect(payload.mailer_subjects_recovery).toBe('Reset your ResumeBuildr password');
    expect(payload.mailer_subjects_email_change).toBe('Confirm your new ResumeBuildr email');

    expect(payload.mailer_templates_confirmation_content.length).toBeGreaterThan(500);
    expect(payload.mailer_templates_recovery_content.length).toBeGreaterThan(500);
    expect(payload.mailer_templates_email_change_content.length).toBeGreaterThan(500);
  });

  it('uses scanner-safe token_hash links instead of {{ .ConfirmationURL }}', () => {
    const payload = buildSupabaseEmailTemplatesPayload(TEMPLATES_DIR);

    expect(payload.mailer_templates_confirmation_content).toContain(
      '{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email'
    );
    expect(payload.mailer_templates_confirmation_content).toContain('1 hour');
    expect(payload.mailer_templates_confirmation_content).not.toContain('24 hours');
    expect(payload.mailer_templates_recovery_content).toContain(
      '{{ .SiteURL }}/reset-password?token_hash={{ .TokenHash }}&amp;type=recovery'
    );
    expect(payload.mailer_templates_email_change_content).toContain(
      '{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email_change'
    );
    expect(payload.mailer_templates_email_change_content).toContain('{{ .NewEmail }}');

    for (const html of [
      payload.mailer_templates_confirmation_content,
      payload.mailer_templates_recovery_content,
      payload.mailer_templates_email_change_content,
    ]) {
      expect(html).not.toContain('{{ .ConfirmationURL }}');
    }
  });

  it('follows ResumeBuildr brand tokens and anti-spam HTML rules', () => {
    const payload = buildSupabaseEmailTemplatesPayload(TEMPLATES_DIR);
    const templates = [
      payload.mailer_templates_confirmation_content,
      payload.mailer_templates_recovery_content,
      payload.mailer_templates_email_change_content,
    ];

    for (const html of templates) {
      expect(html).toContain('<!DOCTYPE html>');
      expect(html).toContain('ResumeBuildr');
      expect(html).toContain('#5742CE');
      expect(html).toContain('#F6F7FB');
      expect(html).toContain('#182139');
      expect(html).toContain('role="presentation"');
      expect(html).not.toMatch(/<img\b/i);
      expect(html).not.toMatch(/<script\b/i);
    }

    // Subject lines must be plain ASCII (no emojis that trigger spam filters)
    for (const subject of Object.values(EMAIL_SUBJECTS)) {
      expect(/^[\x20-\x7E]+$/.test(subject)).toBe(true);
    }
  });
});
