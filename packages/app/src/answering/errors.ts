import type { AnswerErrorCode, ProviderFailure } from '@ocs-desktop/common';

export interface ModelUsage {
	tokens?: number;
	credits?: number;
}

export class AnsweringError extends Error {
	constructor(readonly code: AnswerErrorCode, readonly providerFailure?: ProviderFailure, readonly usage?: ModelUsage) {
		super(code);
	}
}
