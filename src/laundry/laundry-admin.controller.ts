import {
  Controller,
  Delete,
  Get,
  Patch,
  Body,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { LaundryService } from './laundry.service';
import { UpdateLaundryDto } from './dto/update-laundry.dto';
import { AdminScheduleQueryDto } from './dto/admin-schedule-query.dto';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { UserRole } from 'src/users/entities/user.entity';

// 기존 admin/laundry/machines/:id 경로는 그대로 유지된다
@ApiTags('Laundry Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin/laundry')
// RolesGuard는 핸들러의 @Roles만 읽으므로 클래스가 아니라 메서드마다 붙여야 한다
export class LaundryAdminController {
  constructor(private readonly laundryService: LaundryService) {}

  // PATCH /admin/laundry/machines/:id
  @Roles(UserRole.ADMIN)
  @Patch('machines/:id')
  updateMachineStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLaundryDto,
  ) {
    return this.laundryService.updateMachineStatus(id, dto);
  }

  // DELETE /admin/laundry/requests/:id
  @ApiOperation({ summary: '세탁 신청 취소 (관리자, 본인 확인 없음)' })
  @ApiParam({ name: 'id', description: '취소할 세탁 신청 id', example: 1 })
  @ApiResponse({ status: 200, description: '취소 성공' })
  @ApiResponse({
    status: 400,
    description: '이미 완료(DONE)/취소(CANCELED)된 신청',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: '관리자만 접근할 수 있음' })
  @ApiResponse({ status: 404, description: '해당 세탁 신청을 찾을 수 없음' })
  @Roles(UserRole.ADMIN)
  @Delete('requests/:id')
  cancelReservation(@Param('id', ParseIntPipe) id: number) {
    return this.laundryService.cancelReservationByAdmin(id);
  }

  // GET /admin/laundry/schedule?date=YYYY-MM-DD&floor=5
  @ApiOperation({
    summary: '층별 세탁기 시간표 조회 (관리자)',
    description:
      '학생용 시간표와 같은 응답이며, RESERVED 슬롯에만 request_id, user_id, username이 추가됩니다.',
  })
  @ApiResponse({ status: 200, description: '조회 성공' })
  @ApiResponse({ status: 400, description: 'date/floor 누락 또는 형식 오류' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: '관리자만 접근할 수 있음' })
  @Roles(UserRole.ADMIN)
  @Get('schedule')
  getSchedule(@Query() query: AdminScheduleQueryDto) {
    return this.laundryService.getScheduleForAdmin(
      Number(query.floor),
      query.date,
    );
  }
}
