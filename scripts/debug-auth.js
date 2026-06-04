const axios = require('axios');

async function testAuth() {
  const baseURL = 'http://localhost:5000/api';
  
  try {
    console.log('--- Testing Auth Flow ---');
    
    // 1. Register a new user
    const email = `test_debug_${Date.now()}@example.com`;
    console.log(`Registering ${email}...`);
    const regRes = await axios.post(`${baseURL}/auth/register`, {
      name: 'Debug User',
      email,
      password: 'password123'
    });
    
    const token = regRes.data.token;
    console.log('Registration successful, token received.');
    
    // 2. Test /auth/me
    console.log('Testing /auth/me...');
    const meRes = await axios.get(`${baseURL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    
    console.log('/auth/me successful:', meRes.data.user.email);
    
    // 3. Test /bookings (which is where ActivitiesPage might fail)
    console.log('Testing /bookings...');
    const bookingsRes = await axios.get(`${baseURL}/bookings`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    
    console.log('/bookings successful, count:', bookingsRes.data.count);
    
    console.log('--- Auth Flow Working Correct ---');
  } catch (error) {
    console.error('!!! Auth Flow Failed !!!');
    if (error.response) {
      console.error('Status:', error.response.status);
      console.error('Data:', error.response.data);
    } else {
      console.error('Error:', error.message);
    }
  }
}

testAuth();
