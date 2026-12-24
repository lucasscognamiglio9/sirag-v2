# SIRAG v2

A demo of a scale that weighs cattle on their own as they walk to the water trough. Each animal steps onto a platform, its RFID tag says which one it is, and a camera above checks that only one animal is on it before the weight is saved. It works offline and flags problems in the herd, like an animal that hasn't drunk in 36 hours or keeps losing weight.

https://github.com/user-attachments/assets/1e94dae0-25ec-4ae4-b3a6-6d993a08d824

AI video made with Neon and Nano Banana 3.

The demo shows the station in 3D, with an X-ray view of the hardware inside, and runs the camera check in the browser with YOLO. Next.js, TypeScript, Three.js, ONNX Runtime Web. [Live demo](https://sirag-v2.vercel.app).
