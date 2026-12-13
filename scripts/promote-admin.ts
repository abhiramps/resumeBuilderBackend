import 'dotenv/config';
import { UserRole } from '@prisma/client';
import { prisma } from '../src/utils/prisma';
import { supabaseAdmin } from '../src/utils/supabase';

const VALID_ROLES: UserRole[] = ['user', 'admin', 'super_admin'];

async function promoteAdmin() {
  const email = process.argv[2]?.trim().toLowerCase();
  const roleArg = (process.argv[3]?.trim().toLowerCase() || 'super_admin') as UserRole;

  if (!email) {
    console.error('Usage: npm run admin:promote -- <email> [user|admin|super_admin]');
    process.exit(1);
  }

  if (!VALID_ROLES.includes(roleArg)) {
    console.error(`Invalid role "${roleArg}". Must be one of: ${VALID_ROLES.join(', ')}`);
    process.exit(1);
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    console.error(`❌ User not found in database for email: ${email}`);
    console.error('Make sure the user has signed up at least once (or run npm run sync:users).');
    process.exit(1);
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { role: roleArg, isActive: true },
  });

  // Mirror role to Supabase app_metadata (non-user-editable claim)
  const { error: supaError } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
    app_metadata: { role: roleArg },
  });

  if (supaError) {
    console.warn(
      `⚠️  Updated role in Postgres, but failed to mirror to Supabase app_metadata: ${supaError.message}`
    );
  }

  console.log(`✅ Updated ${updated.email} (${updated.id}) to role: ${updated.role}`);
}

promoteAdmin()
  .catch((err) => {
    console.error('❌ Failed to promote admin:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
