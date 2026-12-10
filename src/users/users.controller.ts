import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiConsumes,
  ApiBody,
  ApiParam,
} from '@nestjs/swagger';
import { GetUser } from 'src/auth/decorators/get-user.decorator';
import { JwtAuthGuard } from 'src/auth/guards/jwt-auth.guard';
import { RolesGuard } from 'src/common/guards/roles.guard';
import { Roles } from 'src/common/decorators/roles.decorator';
import { UserRole } from './entities/user.entity';
import { UsersService } from './users.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @ApiOperation({ summary: '내 정보 조회' })
  @ApiResponse({ status: 200, description: '내 정보 조회 성공' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Get('me')
  @UseGuards(JwtAuthGuard) // ★ 이 줄이 토큰 검증을 강제
  getMe(@GetUser() user) {
    return this.usersService.findMe(user.id);
  }

  @ApiOperation({ summary: '비밀번호 변경' })
  @ApiResponse({ status: 200, description: '비밀번호 변경 성공' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Patch('me/password')
  @UseGuards(JwtAuthGuard)
  changePassword(@GetUser() user, @Body() dto: ChangePasswordDto) {
    return this.usersService.changePassword(user.id, dto);
  }

  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: {
        image: {
          type: 'string',
          format: 'binary',
          description: '프로필 이미지 파일',
        },
      },
    },
  })
  @ApiOperation({ summary: '프로필 이미지 업로드' })
  @ApiResponse({ status: 200, description: '프로필 이미지 업로드 성공' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @Patch('me/profile-image')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('image', {
      // 'image'라는 필드명으로 파일 받음. Supabase Storage로 업로드하므로 메모리에만 보관
      storage: memoryStorage(), // 메모리에 올렸다가 supabase로 업로드
    }),
  )
  uploadProfileImage(
    @GetUser() user,
    @UploadedFile() file: Express.Multer.File, //
  ) {
    return this.usersService.updateProfileImage(user.id, file);
  }

  @ApiOperation({ summary: '프로필 이미지 삭제' })
  @ApiResponse({
    status: 200,
    description: '프로필 이미지 삭제 성공 (이미 없어도 200)',
    schema: {
      example: {
        message: '프로필 사진이 삭제되었습니다.',
        profile_image: null,
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: '사용자를 찾을 수 없음' })
  @ApiResponse({ status: 500, description: '스토리지 삭제 실패' })
  @Delete('me/profile-image')
  @UseGuards(JwtAuthGuard)
  deleteProfileImage(@GetUser() user: { id: number }) {
    return this.usersService.deleteProfileImage(user.id);
  }

  @ApiOperation({ summary: '학생 정보 수정 (관리자 전용)' })
  @ApiParam({ name: 'id', description: '수정할 학생 id', example: 1 })
  @ApiResponse({ status: 200, description: '수정 성공' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: '관리자만 접근할 수 있음' })
  @ApiResponse({ status: 404, description: '해당 학생을 찾을 수 없음' })
  @Patch('admin/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  updateByAdmin(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(id, dto);
  }
}
