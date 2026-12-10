import { INestApplication } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { In, Repository } from 'typeorm';
import {
  ADMIN_ACCOUNT,
  STUDENT_ACCOUNT,
  authHeader,
  createTestApp,
  login,
} from './utils/e2e-setup';
import { Laundry } from '../src/laundry/entities/laundry.entity';
import { LaundryRequest } from '../src/laundry/entities/laundry-request.entity';
import { LaundryFixedSchedule } from '../src/laundry/entities/laundry-fixed-schedule.entity';
import { LaundryMachineStatus } from '../src/laundry/dto/update-laundry.dto';
import { ReservationStatus } from '../src/laundry/dto/create-laundry.dto';
import { User } from '../src/users/entities/user.entity';

interface SlotRes {
  machine_no: number;
  start_time: string;
  type: 'FIXED' | 'RESERVED' | 'OPEN';
  [key: string]: unknown;
}

describe('Laundry (e2e)', () => {
  let app: INestApplication<App>;
  let laundryRepo: Repository<Laundry>;
  let requestRepo: Repository<LaundryRequest>;
  let fixedRepo: Repository<LaundryFixedSchedule>;
  let userRepo: Repository<User>;

  let adminToken: string;
  let studentToken: string;
  let studentId: number;
  let studentName: string;

  // 시드와 겹치지 않는 테스트 전용 층 / 2030-01-07(월요일)
  const FLOOR = 9;
  const DATE = '2030-01-07';
  let availableMachine: Laundry; // 1호기
  let brokenMachine: Laundry; // 2호기
  const createdRequestIds: number[] = [];

  const addRequest = async (
    status: ReservationStatus,
    start: string,
    end: string,
    laundryId = availableMachine.id,
  ) => {
    const saved = await requestRepo.save({
      laundry_id: laundryId,
      user_id: studentId,
      room_number: 901,
      start_time: `${DATE}T${start}:00`,
      end_time: `${DATE}T${end}:00`,
      status,
    });
    createdRequestIds.push(saved.id);
    return saved;
  };

  beforeAll(async () => {
    app = await createTestApp();
    laundryRepo = app.get(getRepositoryToken(Laundry));
    requestRepo = app.get(getRepositoryToken(LaundryRequest));
    fixedRepo = app.get(getRepositoryToken(LaundryFixedSchedule));
    userRepo = app.get(getRepositoryToken(User));

    adminToken = (await login(app, ADMIN_ACCOUNT.email, ADMIN_ACCOUNT.password))
      .accessToken;
    const student = await login(
      app,
      STUDENT_ACCOUNT.email,
      STUDENT_ACCOUNT.password,
    );
    studentToken = student.accessToken;
    studentId = student.userId;
    studentName = (await userRepo.findOneByOrFail({ id: studentId })).username;

    // id 오름차순으로 1호기(AVAILABLE), 2호기(BROKEN)
    availableMachine = await laundryRepo.save({
      floor: FLOOR,
      status: LaundryMachineStatus.AVAILABLE,
    });
    brokenMachine = await laundryRepo.save({
      floor: FLOOR,
      status: LaundryMachineStatus.BROKEN,
    });

    const slot = (
      machine_no: number,
      start: string,
      end: string,
      assigned_room: number | null = null,
    ) => ({
      floor: FLOOR,
      day_of_week: 'MON',
      machine_no,
      start_time: `${start}:00`,
      end_time: `${end}:00`,
      assigned_room,
      assigned_room_2: null,
    });
    await fixedRepo.save([
      slot(1, '10:00', '11:00'), // 예약이 걸릴 슬롯 (RESERVED)
      slot(1, '11:00', '12:00', 901), // FIXED
      slot(1, '12:00', '13:00'), // OPEN
      slot(1, '13:00', '14:00'), // 신청 테스트용
      slot(2, '10:00', '11:00'), // 고장 난 세탁기 슬롯
    ]);
  });

  afterAll(async () => {
    await requestRepo.delete({
      laundry_id: In([availableMachine.id, brokenMachine.id]),
    });
    await fixedRepo.delete({ floor: FLOOR });
    await laundryRepo.delete({
      id: In([availableMachine.id, brokenMachine.id]),
    });
    await app.close();
  });

  describe('POST /laundry/requests (고장 난 세탁기 차단)', () => {
    it('BROKEN 세탁기는 409를 반환한다 (시간표 검증보다 먼저)', async () => {
      const res = await request(app.getHttpServer())
        .post('/laundry/requests')
        .set(authHeader(studentToken))
        .send({
          laundry_id: brokenMachine.id,
          room_number: 901,
          start_time: `${DATE}T10:00:00`,
          end_time: `${DATE}T11:00:00`,
        });
      expect(res.status).toBe(409);
      expect((res.body as { message: string }).message).toBe(
        '고장 난 세탁기입니다.',
      );
    });

    it('시간표에 없는 시간이어도 BROKEN이면 400이 아니라 409다', async () => {
      const res = await request(app.getHttpServer())
        .post('/laundry/requests')
        .set(authHeader(studentToken))
        .send({
          laundry_id: brokenMachine.id,
          room_number: 901,
          start_time: `${DATE}T03:00:00`,
          end_time: `${DATE}T04:00:00`,
        });
      expect(res.status).toBe(409);
    });

    it('AVAILABLE 세탁기는 기존대로 신청된다', async () => {
      const res = await request(app.getHttpServer())
        .post('/laundry/requests')
        .set(authHeader(studentToken))
        .send({
          laundry_id: availableMachine.id,
          room_number: 901,
          start_time: `${DATE}T13:00:00`,
          end_time: `${DATE}T14:00:00`,
        });
      expect(res.status).toBe(201);
      expect((res.body as { reservationId: number }).reservationId).toEqual(
        expect.any(Number),
      );
      createdRequestIds.push(
        (res.body as { reservationId: number }).reservationId,
      );
    });
  });

  describe('GET /admin/laundry/schedule · GET /laundry/schedule', () => {
    let reserved: LaundryRequest;

    beforeAll(async () => {
      reserved = await addRequest(ReservationStatus.PENDING, '10:00', '11:00');
    });

    it('관리자: RESERVED 슬롯에만 request_id/user_id/username이 있다', async () => {
      const res = await request(app.getHttpServer())
        .get('/admin/laundry/schedule')
        .query({ date: DATE, floor: FLOOR })
        .set(authHeader(adminToken));

      expect(res.status).toBe(200);
      const slots = res.body as SlotRes[];
      const reservedSlot = slots.find(
        (s) => s.machine_no === 1 && s.start_time.startsWith('10:00'),
      );
      expect(reservedSlot).toMatchObject({
        type: 'RESERVED',
        request_id: reserved.id,
        user_id: studentId,
        username: studentName,
      });

      const others = slots.filter((s) => s.type !== 'RESERVED');
      expect(others.some((s) => s.type === 'FIXED')).toBe(true);
      expect(others.some((s) => s.type === 'OPEN')).toBe(true);
      for (const s of others) {
        expect(s).not.toHaveProperty('request_id');
        expect(s).not.toHaveProperty('user_id');
        expect(s).not.toHaveProperty('username');
      }
    });

    it('학생용 시간표 응답에는 관리자용 필드가 없다', async () => {
      const res = await request(app.getHttpServer())
        .get('/laundry/schedule')
        .query({ date: DATE, floor: FLOOR })
        .set(authHeader(studentToken));

      expect(res.status).toBe(200);
      const slots = res.body as SlotRes[];
      expect(slots.some((s) => s.type === 'RESERVED')).toBe(true);
      for (const s of slots) {
        expect(Object.keys(s).sort()).toEqual(
          [
            'end_time',
            'machine_no',
            'room_number',
            'room_number_2',
            'start_time',
            'type',
          ].sort(),
        );
      }
    });

    it('STUDENT는 403', async () => {
      const res = await request(app.getHttpServer())
        .get('/admin/laundry/schedule')
        .query({ date: DATE, floor: FLOOR })
        .set(authHeader(studentToken));
      expect(res.status).toBe(403);
    });

    it('토큰이 없으면 401', async () => {
      const res = await request(app.getHttpServer())
        .get('/admin/laundry/schedule')
        .query({ date: DATE, floor: FLOOR });
      expect(res.status).toBe(401);
    });

    it.each([
      ['date 누락', { floor: FLOOR }],
      ['floor 누락', { date: DATE }],
      ['date 형식 오류', { date: '2030/01/07', floor: FLOOR }],
      ['존재하지 않는 날짜', { date: '2030-02-31', floor: FLOOR }],
      ['floor가 정수가 아님', { date: DATE, floor: 'abc' }],
      ['floor가 소수', { date: DATE, floor: '5.5' }],
    ])('%s이면 400', async (_name, query) => {
      const res = await request(app.getHttpServer())
        .get('/admin/laundry/schedule')
        .query(query)
        .set(authHeader(adminToken));
      expect(res.status).toBe(400);
    });
  });

  describe('DELETE /admin/laundry/requests/:id', () => {
    it('토큰이 없으면 401', async () => {
      const res = await request(app.getHttpServer()).delete(
        '/admin/laundry/requests/1',
      );
      expect(res.status).toBe(401);
    });

    it('STUDENT는 403', async () => {
      const target = await addRequest(
        ReservationStatus.PENDING,
        '15:00',
        '16:00',
      );
      const res = await request(app.getHttpServer())
        .delete(`/admin/laundry/requests/${target.id}`)
        .set(authHeader(studentToken));
      expect(res.status).toBe(403);
    });

    it.each([ReservationStatus.PENDING, ReservationStatus.IN_USE])(
      'ADMIN이 다른 학생의 %s 신청을 취소한다',
      async (status) => {
        const target = await addRequest(status, '16:00', '17:00');
        const res = await request(app.getHttpServer())
          .delete(`/admin/laundry/requests/${target.id}`)
          .set(authHeader(adminToken));

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ message: '세탁 신청이 취소되었습니다.' });
        const after = await requestRepo.findOneByOrFail({ id: target.id });
        expect(after.status).toBe(ReservationStatus.CANCELED);
      },
    );

    it.each([ReservationStatus.DONE, ReservationStatus.CANCELED])(
      '%s 신청은 400',
      async (status) => {
        const target = await addRequest(status, '17:00', '18:00');
        const res = await request(app.getHttpServer())
          .delete(`/admin/laundry/requests/${target.id}`)
          .set(authHeader(adminToken));

        expect(res.status).toBe(400);
        const after = await requestRepo.findOneByOrFail({ id: target.id });
        expect(after.status).toBe(status);
      },
    );

    it('없는 id는 404', async () => {
      const res = await request(app.getHttpServer())
        .delete('/admin/laundry/requests/999999999')
        .set(authHeader(adminToken));
      expect(res.status).toBe(404);
      expect((res.body as { message: string }).message).toBe(
        '해당 세탁 신청을 찾을 수 없습니다.',
      );
    });

    it('STUDENT는 PATCH /admin/laundry/machines/:id도 403', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/admin/laundry/machines/${availableMachine.id}`)
        .set(authHeader(studentToken))
        .send({ status: LaundryMachineStatus.BROKEN });
      expect(res.status).toBe(403);
    });

    it('기존 관리자 라우트 PATCH /admin/laundry/machines/:id가 유지된다', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/admin/laundry/machines/${availableMachine.id}`)
        .set(authHeader(adminToken))
        .send({ status: LaundryMachineStatus.AVAILABLE });
      expect(res.status).toBe(200);
    });
  });
});
