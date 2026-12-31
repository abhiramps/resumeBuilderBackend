import { User, Session } from '@supabase/supabase-js';

export interface SignUpData {
  email: string;
  password: string;
  fullName: string;
}

export interface SignInData {
  email: string;
  password: string;
}

export type EnrichedAuthUser = User & {
  role?: string;
  fullName?: string;
  avatarUrl?: string;
  isEmailVerified?: boolean;
};

export interface AuthResponse {
  user: EnrichedAuthUser | null;
  session: Session | null;
  requiresEmailVerification?: boolean;
}

export interface TokenPayload {
  userId: string;
  email: string;
  role?: string;
}
