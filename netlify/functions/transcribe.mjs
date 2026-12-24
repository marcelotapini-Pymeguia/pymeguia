import transcribe from '../lib/transcribe-handler.js';
import { serve } from '../lib/serve.mjs';

export default serve(transcribe.handler, { binary: true });
