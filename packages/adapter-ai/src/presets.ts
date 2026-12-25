/** How the farm talks to a provider. */
export type AiKind = 'openai' | 'anthropic';

/** A provider with its values filled in, shown as a tile when a person adds a connection. */
export interface AiPreset {
  id: string;
  label: string;
  kind: AiKind;
  /** Null when the person enters the address. */
  baseUrl: string | null;
  /** Where to get a key; null when the provider needs none or has no single page for it. */
  keyUrl: string | null;
  needsKey: boolean;
  editableAddress: boolean;
  /** The free tier may use what it is sent to train models. */
  trainingWarning: boolean;
  /** Models that sorted the colour test set well (colour suggestions spec, "The experiment"). */
  checkedModels: string[];
  /** Models that passed the trial of commands in the bot, by its mode (bot commands spec, "The trial"). */
  commandModels: { simple: string[]; smart: string[] };
}

const preset = (
  values: Pick<AiPreset, 'id' | 'label' | 'baseUrl' | 'keyUrl'> & Partial<AiPreset>,
): AiPreset => ({
  kind: 'openai',
  needsKey: true,
  editableAddress: false,
  trainingWarning: false,
  checkedModels: [],
  commandModels: { simple: [], smart: [] },
  ...values,
});

/** Base addresses checked against each provider's documentation on 21 December 2026. */
export const AI_PRESETS: readonly AiPreset[] = [
  preset({
    id: 'kilo',
    label: 'Kilo',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    keyUrl: null,
    needsKey: false,
    trainingWarning: true,
    checkedModels: ['upstage/solar-mini-4-5-free'],
  }),
  preset({
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    trainingWarning: true,
  }),
  preset({
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    keyUrl: 'https://platform.claude.com/settings/keys',
    checkedModels: ['claude-haiku-5-5'],
    commandModels: { simple: ['claude-haiku-5-5'], smart: ['claude-sonnet-5-6'] },
  }),
  preset({
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
  }),
  preset({
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    trainingWarning: true,
  }),
  preset({
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  }),
  preset({
    id: 'qwen',
    label: 'Qwen (Alibaba Cloud)',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    keyUrl: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key',
  }),
  preset({
    id: 'zai',
    label: 'GLM (Z.AI)',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
  }),
  preset({
    id: 'minimax',
    label: 'MiniMax',
    baseUrl: 'https://api.minimax.io/v1',
    keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
  }),
  preset({
    id: 'moonshot',
    label: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.ai/v1',
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
  }),
  preset({
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
  }),
  preset({
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
  }),
  preset({
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    keyUrl: null,
    needsKey: false,
    editableAddress: true,
  }),
  preset({
    id: 'lm-studio',
    label: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    keyUrl: null,
    needsKey: false,
    editableAddress: true,
  }),
  preset({
    id: 'custom',
    label: 'Your own address',
    baseUrl: null,
    keyUrl: null,
    needsKey: false,
    editableAddress: true,
  }),
];
