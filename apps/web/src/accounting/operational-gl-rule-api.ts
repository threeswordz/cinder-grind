import {apiRequest} from '../api/client';
import {createOperationalGlRuleHttpPort} from './operational-gl-rule-http';
import type {RuleScope,RuleAccount} from './operational-gl-rule-workbench';

// Explicit composition only: never mounted in the ordinary application.
export function operationalGlRuleApiPort(scope:RuleScope,accounts:readonly RuleAccount[]){
 return createOperationalGlRuleHttpPort((path,options)=>apiRequest<unknown>(path,options),scope,accounts);
}
