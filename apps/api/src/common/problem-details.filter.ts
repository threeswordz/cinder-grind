import { physicalSourceException } from './physical-source-error';
import { materialUomException } from '../master-data/material-uom-errors';
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

import { safeOperationalErrorName, serializeOperationalEvent } from './operational-log';
import { monetaryPolicyException } from './monetary-policy';
import { problemDetailsEnvelope, safeRequestPath, type HttpExceptionBody } from './problem-details-envelope';
export { safeRequestPath } from './problem-details-envelope';

type CorrelatedRequest = { url?: string; correlationId?: string };
type HttpResponse = {
  status(code: number): HttpResponse;
  type?(contentType: string): HttpResponse;
  json(body: unknown): void;
};
export function productionErrorLogContext(
  exception: unknown,
  request: CorrelatedRequest,
) {
  return {
    errorName: safeOperationalErrorName(exception),
    path: safeRequestPath(request.url),
    correlationId: request.correlationId ?? '',
  };
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    exception = materialUomException(exception) ?? physicalSourceException(exception) ?? monetaryPolicyException(exception) ?? exception;
    const http = host.switchToHttp();
    const request = http.getRequest<CorrelatedRequest>();
    const response = http.getResponse<HttpResponse>();
    const httpException = exception instanceof HttpException ? exception : undefined;
    const isHttpException = httpException !== undefined;
    const status = httpException?.getStatus() ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const exceptionBody = httpException?.getResponse();
    const body: HttpExceptionBody =
      typeof exceptionBody === 'object' && exceptionBody !== null
        ? (exceptionBody as HttpExceptionBody)
        : {};

    if (!isHttpException) {
      this.logger.error(
        serializeOperationalEvent(
          'http.unhandled_error',
          productionErrorLogContext(exception, request),
        ),
      );
    }

    response.status(status);
    response.type?.('application/problem+json');
    response.json(problemDetailsEnvelope(status, body, request, status < 500 ? httpException?.message : undefined));
  }
}
