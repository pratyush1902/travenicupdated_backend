try {
    console.log('Testing controller...');
    require('./src/controllers/subscription.controller');
    console.log('Controller OK');
    
    console.log('Testing routes...');
    require('./src/routes/subscription.routes');
    console.log('Routes OK');
} catch (e) {
    console.error('Test failed:');
    console.error(e);
}
