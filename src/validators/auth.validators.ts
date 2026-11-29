import Joi from 'joi';

export const signUpSchema = Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().min(8).max(128).required(),
    fullName: Joi.string().trim().min(2).max(120).required(),
});

export const signInSchema = Joi.object({
    email: Joi.string().email().required(),
    password: Joi.string().max(128).required(),
});

export const resetPasswordSchema = Joi.object({
    email: Joi.string().email().required(),
});

export const updatePasswordSchema = Joi.object({
    password: Joi.string().min(8).max(128).required(),
});

export const refreshTokenSchema = Joi.object({
    refresh_token: Joi.string().min(1).required(),
});

export const verifyEmailSchema = Joi.object({
    token: Joi.string().min(1).required(),
});

export const resendVerificationSchema = Joi.object({
    email: Joi.string().email().required(),
});

export const updateProfileSchema = Joi.object({
    fullName: Joi.string().trim().min(1).max(120),
    avatarUrl: Joi.string().uri({ scheme: ['http', 'https'] }).allow(null, ''),
}).min(1);
