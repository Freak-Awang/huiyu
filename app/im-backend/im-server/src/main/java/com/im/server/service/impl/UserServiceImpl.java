package com.im.server.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.im.common.dto.UserProfileVO;
import com.im.common.entity.SysDept;
import com.im.common.entity.SysUser;
import com.im.common.exception.BusinessException;
import com.im.common.result.PageResult;
import com.im.server.mapper.DeptMapper;
import com.im.server.mapper.UserMapper;
import com.im.server.service.FileRetentionService;
import com.im.server.service.UserService;
import com.im.server.websocket.WebSocketSessionManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.util.StringUtils;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Objects;

/**
 * 用户服务实现：处理用户资料维护、密码管理、账号禁用及用户变更广播。
 */
@Service
public class UserServiceImpl implements UserService {

    private static final Logger log = LoggerFactory.getLogger(UserServiceImpl.class);
    private static final int MAX_SIGNATURE_LENGTH = 128;
    private static final int MIN_PASSWORD_LENGTH = 6;
    private static final int MAX_PASSWORD_LENGTH = 18;

    @Autowired
    private UserMapper userMapper;

    @Autowired
    private DeptMapper deptMapper;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private WebSocketSessionManager sessionManager;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired(required = false)
    private FileRetentionService fileRetentionService;

    @Override
    public SysUser getById(Long id) {
        SysUser user = userMapper.selectById(id);
        if (user == null) {
            throw new BusinessException(404, "User not found");
        }
        return user;
    }

    @Override
    public UserProfileVO getProfileById(Long id) {
        return toProfileVO(getById(id));
    }

    @Override
    public List<SysUser> listByDeptId(Long deptId) {
        LambdaQueryWrapper<SysUser> wrapper = new LambdaQueryWrapper<>();
        if (deptId == null) {
            wrapper.isNull(SysUser::getDeptId);
        } else {
            wrapper.eq(SysUser::getDeptId, deptId);
        }
        wrapper.eq(SysUser::getStatus, 1);
        return userMapper.selectList(wrapper);
    }

    @Override
    public List<UserProfileVO> listProfilesByDeptId(Long deptId) {
        return toProfileVOList(listByDeptId(deptId));
    }

    @Override
    public PageResult<SysUser> pageUsers(String keyword, Integer status, int page, int pageSize) {
        page = Math.max(1, page);
        pageSize = Math.min(100, Math.max(1, pageSize));
        LambdaQueryWrapper<SysUser> wrapper = new LambdaQueryWrapper<>();
        if (StringUtils.hasText(keyword)) {
            wrapper.and(w -> w.like(SysUser::getUsername, keyword)
                             .or()
                             .like(SysUser::getNickname, keyword));
        }
        if (status != null) {
            wrapper.eq(SysUser::getStatus, status);
        }
        wrapper.orderByDesc(SysUser::getCreateTime);

        Page<SysUser> pageResult = new Page<>(page, pageSize);
        pageResult = userMapper.selectPage(pageResult, wrapper);

        return PageResult.success(pageResult.getRecords(), pageResult.getTotal(), page, pageSize);
    }

    @Override
    public PageResult<UserProfileVO> pageProfiles(String keyword, Integer status, int page, int pageSize) {
        PageResult<SysUser> result = pageUsers(keyword, status, page, pageSize);
        List<UserProfileVO> profiles = toProfileVOList(result.getData());
        return PageResult.success(profiles, result.getTotal(), result.getPage(), result.getPageSize());
    }

    @Override
    public SysUser create(SysUser user) {
        validateNewPassword(user.getPassword());
        user.setPassword(passwordEncoder.encode(user.getPassword()));
        user.setTokenVersion(0);
        user.setCreateTime(LocalDateTime.now());
        user.setUpdateTime(LocalDateTime.now());
        userMapper.insert(user);
        return user;
    }

    /**
     * 更新用户信息。
     * <p>
     * 递增 tokenVersion 使旧 Token 失效，并强制关闭该用户所有 WebSocket 会话，
     * 确保资料变更后客户端重新认证。
     */
    @Override
    public SysUser update(SysUser user) {
        SysUser current = getById(user.getId());
        boolean wasActiveAdmin = "admin".equalsIgnoreCase(current.getRole()) && Integer.valueOf(1).equals(current.getStatus());
        boolean willLoseAdmin = (user.getRole() != null && !"admin".equalsIgnoreCase(user.getRole()))
                || (user.getStatus() != null && !Integer.valueOf(1).equals(user.getStatus()));
        if (wasActiveAdmin && willLoseAdmin) {
            assertNotLastActiveAdmin(current.getId());
        }
        user.setUpdateTime(LocalDateTime.now());
        user.setPassword(null);
        user.setTokenVersion((current.getTokenVersion() != null ? current.getTokenVersion() : 0) + 1);
        userMapper.updateById(user);
        if (user.getDeptId() == null && current.getDeptId() != null) {
            // Allow admins to unassign a user's department despite MyBatis-Plus default NOT_NULL update strategy.
            userMapper.update(null, new LambdaUpdateWrapper<SysUser>()
                    .eq(SysUser::getId, user.getId())
                    .set(SysUser::getDeptId, null));
        }
        SysUser saved = getById(user.getId());
        sessionManager.closeSessionsForUser(saved.getId());
        notifyUserUpdated(saved);
        return saved;
    }

    /**
     * 删除用户（软删除）。
     * <p>
     * 将状态置为禁用并递增 tokenVersion，强制用户下线。
     */
    @Override
    public void delete(Long id) {
        SysUser user = getById(id);
        if ("admin".equalsIgnoreCase(user.getRole()) && Integer.valueOf(1).equals(user.getStatus())) {
            assertNotLastActiveAdmin(user.getId());
        }
        user.setStatus(0);
        user.setTokenVersion((user.getTokenVersion() != null ? user.getTokenVersion() : 0) + 1);
        user.setUpdateTime(LocalDateTime.now());
        userMapper.updateById(user);
        sessionManager.closeSessionsForUser(id);
        notifyUserUpdated(user);
    }

    private void assertNotLastActiveAdmin(Long excludingUserId) {
        Long remainingAdmins = userMapper.selectCount(new LambdaQueryWrapper<SysUser>()
                .eq(SysUser::getRole, "admin")
                .eq(SysUser::getStatus, 1)
                .ne(SysUser::getId, excludingUserId));
        if (remainingAdmins == null || remainingAdmins <= 0) {
            throw new BusinessException(409, "不能禁用或降级最后一个启用的管理员账号");
        }
    }

    @Override
    public void updatePassword(Long userId, String oldPassword, String newPassword) {
        SysUser user = getById(userId);
        if (oldPassword == null || !passwordEncoder.matches(oldPassword, user.getPassword())) {
            throw new BusinessException(400, "Current password is incorrect");
        }
        validateNewPassword(newPassword);
        user.setPassword(passwordEncoder.encode(newPassword));
        user.setTokenVersion((user.getTokenVersion() != null ? user.getTokenVersion() : 0) + 1);
        user.setUpdateTime(LocalDateTime.now());
        userMapper.updateById(user);
        sessionManager.closeSessionsForUser(userId);
    }

    @Override
    public void resetPassword(Long userId, String newPassword) {
        validateNewPassword(newPassword);
        SysUser user = getById(userId);
        user.setPassword(passwordEncoder.encode(newPassword));
        user.setTokenVersion((user.getTokenVersion() != null ? user.getTokenVersion() : 0) + 1);
        user.setUpdateTime(LocalDateTime.now());
        userMapper.updateById(user);
        sessionManager.closeSessionsForUser(userId);
    }

    private void validateNewPassword(String password) {
        // 与管理端一致：只检查空白，不修改密码本身（包括首尾空格）。
        if (password == null || password.codePoints().allMatch(character ->
                Character.isWhitespace(character) || Character.isSpaceChar(character) || character == 0xFEFF)) {
            throw new BusinessException(400, "密码不能为空或全为空白");
        }
        if (password.length() < MIN_PASSWORD_LENGTH || password.length() > MAX_PASSWORD_LENGTH) {
            throw new BusinessException(400, "密码需为6至18位");
        }
    }

    @Override
    public UserProfileVO updateProfile(Long userId, String nickname, String email, String phone, String signature) {
        SysUser user = getById(userId);
        String normalizedSignature = normalizeSignature(signature);
        LocalDateTime now = LocalDateTime.now();
        user.setNickname(nickname);
        user.setEmail(email);
        user.setPhone(phone);
        user.setSignature(normalizedSignature);
        user.setUpdateTime(now);
        // Use LambdaUpdateWrapper so clearing signature/email/phone to null persists in MySQL.
        userMapper.update(null, new LambdaUpdateWrapper<SysUser>()
                .eq(SysUser::getId, userId)
                .set(SysUser::getNickname, nickname)
                .set(SysUser::getEmail, email)
                .set(SysUser::getPhone, phone)
                .set(SysUser::getSignature, normalizedSignature)
                .set(SysUser::getUpdateTime, now));
        notifyUserUpdated(user);
        return toProfileVO(user);
    }

    @Override
    public UserProfileVO updateAvatar(Long userId, String avatar) {
        SysUser user = getById(userId);
        String previousAvatar = user.getAvatar();
        LocalDateTime now = LocalDateTime.now();
        user.setAvatar(avatar);
        user.setUpdateTime(now);
        userMapper.update(null, new LambdaUpdateWrapper<SysUser>()
                .eq(SysUser::getId, userId)
                .set(SysUser::getAvatar, avatar)
                .set(SysUser::getUpdateTime, now));
        if (!Objects.equals(previousAvatar, avatar)) {
            retireAvatarAfterCommit(previousAvatar);
        }
        notifyUserUpdated(user);
        return toProfileVO(user);
    }

    private void retireAvatarAfterCommit(String avatarPath) {
        if (fileRetentionService == null || !StringUtils.hasText(avatarPath)) {
            return;
        }
        String prefix = "/api/files/download/";
        if (!avatarPath.startsWith(prefix)) {
            return;
        }
        String rawId = avatarPath.substring(prefix.length()).trim();
        if (!rawId.matches("\\d+")) {
            return;
        }
        Long previousFileId = Long.parseLong(rawId);
        Runnable retire = () -> {
            try {
                fileRetentionService.retireFile(previousFileId);
            } catch (Exception e) {
                log.warn("Failed to retire previous user avatar fileId={}", previousFileId, e);
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    retire.run();
                }
            });
        } else {
            retire.run();
        }
    }

    private String normalizeSignature(String signature) {
        if (signature == null) {
            return null;
        }
        String trimmed = signature.trim();
        if (!StringUtils.hasText(trimmed)) {
            return null;
        }
        if (trimmed.length() > MAX_SIGNATURE_LENGTH) {
            throw new BusinessException(400, "个性签名最多128字");
        }
        return trimmed;
    }

    private List<UserProfileVO> toProfileVOList(List<SysUser> users) {
        if (users == null || users.isEmpty()) {
            return List.of();
        }
        java.util.Set<Long> deptIds = users.stream()
                .map(SysUser::getDeptId)
                .filter(Objects::nonNull)
                .collect(java.util.stream.Collectors.toSet());
        java.util.Map<Long, String> deptNames = java.util.Collections.emptyMap();
        if (!deptIds.isEmpty()) {
            List<SysDept> depts = deptMapper.selectBatchIds(deptIds);
            if (depts != null) {
                deptNames = depts.stream()
                        .filter(d -> d.getId() != null && d.getName() != null)
                        .collect(java.util.stream.Collectors.toMap(SysDept::getId, SysDept::getName, (a, b) -> a));
            }
        }
        java.util.Map<Long, String> finalDeptNames = deptNames;
        return users.stream().map(user -> toProfileVO(user, finalDeptNames.get(user.getDeptId()))).toList();
    }

    private UserProfileVO toProfileVO(SysUser user) {
        String deptName = null;
        if (user.getDeptId() != null) {
            SysDept dept = deptMapper.selectById(user.getDeptId());
            deptName = dept != null ? dept.getName() : null;
        }
        return toProfileVO(user, deptName);
    }

    private UserProfileVO toProfileVO(SysUser user, String deptName) {
        UserProfileVO profile = new UserProfileVO();
        profile.setUserId(user.getId());
        profile.setUsername(user.getUsername());
        profile.setNickname(user.getNickname());
        profile.setAvatar(user.getAvatar());
        profile.setSignature(user.getSignature());
        profile.setEmail(user.getEmail());
        profile.setPhone(user.getPhone());
        profile.setDeptId(user.getDeptId());
        profile.setRole(user.getRole());
        profile.setStatus(user.getStatus());
        profile.setUpdatedAt(user.getUpdateTime());
        profile.setDeptName(deptName);
        return profile;
    }

    private void notifyUserUpdated(SysUser user) {
        try {
            ObjectNode message = objectMapper.createObjectNode();
            message.put("cmd", "USER_UPDATED");
            message.set("data", objectMapper.valueToTree(toProfileVO(user)));
            String payload = objectMapper.writeValueAsString(message);
            for (Long onlineUserId : List.copyOf(sessionManager.getConnectedUserIds())) {
                sessionManager.sendToUser(onlineUserId, payload);
            }
        } catch (Exception e) {
            log.error("Failed to publish USER_UPDATED for userId={}", user.getId(), e);
        }
    }
}
