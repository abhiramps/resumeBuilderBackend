import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { BadRequestError } from '../utils/errors';

function humanizeFieldKey(rawKey: string): string {
  // Strip array brackets and leading content./personalInfo. prefixes for fallback messages
  const segments = rawKey
    .replace(/\[\d+\]/g, '')
    .split('.')
    .filter((seg) => seg && seg !== 'content' && seg !== 'personalInfo');
  const leaf = segments[segments.length - 1] || rawKey;
  const spaced = leaf
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return spaced.length > 0 ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : rawKey;
}

function cleanJoiMessage(raw: string): string {
  // If Joi prefixed the message with a quoted dotted path like "content.personalInfo.linkedin",
  // replace that technical path with a readable label.
  let cleaned = raw.trim().replace(/^"([^"]+)"/, (_match, pathLabel: string) => {
    if (pathLabel.includes('.') || pathLabel.includes('[')) {
      return humanizeFieldKey(pathLabel);
    }
    return pathLabel;
  });

  // Remove any remaining Joi quotes and make technical URI phrasing clearer
  cleaned = cleaned
    .replace(/"/g, '')
    .replace(/must be a valid uri with a scheme matching.*$/i, 'must be a valid URL starting with http:// or https://')
    .replace(/must be a valid uri$/i, 'must be a valid URL starting with http:// or https://')
    .trim();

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
          : fields.length > 1 && fields[0]?.message
            ? `${fields[0].message} (and ${fields.length - 1} more ${fields.length - 1 === 1 ? 'issue' : 'issues'})`
            : 'Please check the highlighted fields and try again.';

      throw new BadRequestError(summary, 'VALIDATION_ERROR', { fields });
    }

    next();
  };
};
