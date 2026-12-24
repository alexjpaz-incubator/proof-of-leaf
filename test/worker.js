// The real Worker with a stand-in for Workers AI, so tests need no Cloudflare account.
// Test "images" are text such as "jpeg|healthy": the word is the state the model reports.
// "slow" takes a moment, "cat" is not a plant, "down" is a model that fails, and "odd" one that ignores the format.
import worker from '../src/worker.js';

const CARE = { water: 'When the top inch is dry.', light: 'Bright, indirect.', humidity: 'Average.', soil: 'Drains well.', feeding: 'Monthly in summer.', tip: 'Overwatering.' };

// The model's failures end when this is asked for, so a retry can work.
let down = true;

const AI = {
  async run(model, { messages }) {
    const [{ text: prompt }, image] = messages[0].content;
    const tag = image ? atob(image.image_url.url.split(',')[1]).split('|')[1] : '';
    if ((tag === 'down' && down) || prompt.includes('"down"')) throw new Error('AI unavailable');
    if (tag === 'slow') await new Promise((r) => setTimeout(r, 1500));
    const species = image ? 'Pothos' : prompt.match(/this one: "(.*)"/)[1];
    const reply = tag === 'cat' ? { is_plant: false } : tag === 'odd'
      ? { is_plant: true, species: 5, water_days: 'often', care: null, alternatives: 'x', health: { state: 'zombie', water: 'wine', actions: 'none' } }
      : {
        is_plant: true, species, latin: 'Epipremnum aureum', confidence: 'medium', alternatives: ['Philodendron'], water_days: image ? 7 : 14, care: CARE,
        health: {
          seen: prompt, state: tag === 'down' || tag === 'slow' ? 'healthy' : tag, confidence: 'high', water: tag === 'struggling' ? 'less' : 'ok', light: 'more',
          summary: `Looks ${tag}.`, actions: ['Scratch a stem and look for green.'],
        },
      };
    return { choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` } }] };
  },
};

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/api/test/ai-up') { down = false; return new Response('ok'); }
    return worker.fetch(request, { ...env, AI }, ctx);
  },
};
