import fs from 'fs';
import path from 'path';

export const EMAIL_SUBJECTS = {
  confirmation: 'Confirm your ResumeBuildr email',
  recovery: 'Reset your ResumeBuildr password',
  emailChange: 'Confirm your new ResumeBuildr email',
} as const;

export interface SupabaseEmailTemplatesPayload {
  mailer_subjects_confirmation: string;
  mailer_templates_confirmation_content: string;
  mailer_subjects_recovery: string;
  mailer_templates_recovery_content: string;
  mailer_subjects_email_change: string;
  mailer_templates_email_change_content: string;
}

const DEFAULT_TEMPLATES_DIR = path.resolve(__dirname, '../email-templates');

export function buildSupabaseEmailTemplatesPayload(
  templatesDir: string = DEFAULT_TEMPLATES_DIR
): SupabaseEmailTemplatesPayload {
  const readTemplate = (filename: string): string =>
    fs.readFileSync(path.join(templatesDir, filename), 'utf8').trim();

  return {
    mailer_subjects_confirmation: EMAIL_SUBJECTS.confirmation,
    mailer_templates_confirmation_content: readTemplate('confirm-signup.html'),
    mailer_subjects_recovery: EMAIL_SUBJECTS.recovery,
    mailer_templates_recovery_content: readTemplate('reset-password.html'),
    mailer_subjects_email_change: EMAIL_SUBJECTS.emailChange,
    mailer_templates_email_change_content: readTemplate('change-email.html'),
  };
}

function getArgValue(args: string[], prefix: string): string | undefined {
  const found = args.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run');
  const payload = buildSupabaseEmailTemplatesPayload();

  if (isDryRun) {
    console.log('Dry run — Supabase Auth email templates payload summary:');
    console.log(`  confirmation: "${payload.mailer_subjects_confirmation}" (${Buffer.byteLength(payload.mailer_templates_confirmation_content, 'utf8')} bytes)`);
    console.log(`  recovery:     "${payload.mailer_subjects_recovery}" (${Buffer.byteLength(payload.mailer_templates_recovery_content, 'utf8')} bytes)`);
    console.log(`  email_change: "${payload.mailer_subjects_email_change}" (${Buffer.byteLength(payload.mailer_templates_email_change_content, 'utf8')} bytes)`);
    return;
  }

  const accessToken = process.env.SUPABASE_ACCESS_TOKEN?.trim();
  const projectRef = (
    getArgValue(args, '--project-ref=') || process.env.SUPABASE_PROJECT_REF
  )?.trim();

  if (!accessToken) {
    throw new Error(
      'Missing SUPABASE_ACCESS_TOKEN environment variable (create a scoped PAT at https://supabase.com/dashboard/account/tokens).'
    );
  }
  if (!projectRef) {
    throw new Error(
      'Missing project ref. Pass --project-ref=<ref> or set SUPABASE_PROJECT_REF.'
    );
  }

  const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/config/auth`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Supabase Management API failed (${response.status} ${response.statusText}): ${body}`
    );
  }

  console.log(`Successfully synced 3 email templates to Supabase project "${projectRef}".`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
