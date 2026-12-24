import chat from '../lib/chat-handler.js';
import { serve } from '../lib/serve.mjs';

export default serve(chat.handler);
