const axios = require('axios');
require('dotenv').config({ path: 'd:/TravenicV1/travenic-backend/.env' });

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

async function testGroq() {
  console.log('Testing Groq connection...');
  try {
    const response = await axios.post(
      GROQ_URL,
      {
        model: 'llama-3.3-70b-versatile',
        messages: [{ role: 'user', content: 'Hello, say "Groq is working"' }],
        max_tokens: 10,
      },
      {
        headers: {
          'Authorization': `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      }
    );
    console.log('Success:', response.data.choices[0].message.content);
  } catch (error) {
    console.error('Error:', error.response?.data || error.message);
  }
}

testGroq();
