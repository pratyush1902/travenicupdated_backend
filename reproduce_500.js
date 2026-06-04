const axios = require('axios');

async function test() {
  const API_URL = 'http://localhost:5005/api';
  const tripId = '592d2445-ab88-4e1f-bb1c-f13b86c4db04';
  const dayId = '2';

  try {
    // We need a token. I'll use the John Pro credentials to log in.
    const loginRes = await axios.post(`${API_URL}/auth/login`, {
      email: 'pro@travenic.com',
      password: 'password123'
    });
    const token = loginRes.data.token;

    console.log(`Testing GET /trips/${tripId}/days/${dayId}...`);
    const res = await axios.get(`${API_URL}/trips/${tripId}/days/${dayId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    console.log('Response:', res.data);
  } catch (error) {
    console.error('Error Status:', error.response?.status);
    console.error('Error Data:', error.response?.data);
  }
}

test();
