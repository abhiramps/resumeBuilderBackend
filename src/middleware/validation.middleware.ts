import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { BadRequestError } from '../utils/errors';

function cleanJoiMessage(raw: string): string {
  // Remove Joi's escaped double-quotes around field names and capitalize nicely
  const cleaned = raw.replace(/"/g, '').trim();
  return cleaned.length > 0 ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : cleaned;
}

export const validateRequest = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction) => {
    const { error } = schema.validate(req.body, { abortEarly: false });

    if (error) {
      const fields = error.details.map((detail) => ({
        field: detail.path.join('.') || 'body',
        message: cleanJoiMessage(detail.message),
      }));

      const summary =
        fields.length === 1 && fields[0]?.message
          ? fields[0].message
          : 'Please check the highlighted fields and try again.';

      throw new BadRequestError(summary, 'VALIDATION_ERROR', { fields });
    }

    next();
  };
};
