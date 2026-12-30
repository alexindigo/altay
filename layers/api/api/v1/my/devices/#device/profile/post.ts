import { answer } from '#altay/admin/handler.ts';
import { ROUTES } from '#altay/admin/routes.ts';

export default answer(ROUTES['POST /my/devices/:device/profile']);
