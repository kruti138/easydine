let razorpaySdk: Promise<void> | undefined;

export function loadRazorpaySdk(): Promise<void> {
  if ((window as any).Razorpay) return Promise.resolve();
  if (razorpaySdk) return razorpaySdk;

  const script = document.createElement('script');
  razorpaySdk = new Promise<void>((resolve, reject) => {
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.dataset.easydineRazorpay = 'true';
    script.onload = () => {
      if ((window as any).Razorpay) resolve();
      else reject(new Error('Razorpay checkout is unavailable'));
    };
    script.onerror = () => reject(new Error('Unable to load Razorpay checkout'));
    document.head.appendChild(script);
  }).catch((error) => {
    script.remove();
    razorpaySdk = undefined;
    throw error;
  });
  return razorpaySdk;
}
